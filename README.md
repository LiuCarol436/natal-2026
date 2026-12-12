# Natal 2026

Convite de Natal com confirmação de presença e painel da organizadora.

- `/` convite público: nome, se vai, quantas pessoas, pratos da ceia, recado.
- `/painel` painel protegido por senha: totais, quem respondeu, quem falta, pratos da ceia, observações, resumo para WhatsApp.

Sem dependências: Node 22 puro, dados num arquivo JSON no volume `/data` (com cópia diária).
Roda na VPS pelo `docker-compose.yml` (Node + Caddy com HTTPS automático).
Para atualizar: envie para `main` e reinicie o projeto no Docker Manager.
