# Quibo engine image

Not published and not deployed. Build from the repo root:

```sh
docker build -f docker/quibo-engine/Dockerfile -t quibo-engine .
docker run --network host -v quibo-engine-data:/data \
  -e QUIBO_ENGINE_DSN=postgres://USER:PASSWORD@127.0.0.1:5432/quibo quibo-engine
```

- Configuration is the `QUIBO_ENGINE_*` variables: `DSN` (required), `CENTRAL_DSN`, `HOST`, `PORT`, `RUNNER`, `SECRET_NAMES`, `OPTIONS`.
- The API only binds loopback or a Tailscale address, so a published port (`-p`) cannot reach it. Use host networking (Linux).
- `/data` holds the env file, with the DSN and the issued token. Keep it to keep the same machine and token.
- `CENTRAL_DSN` may carry an [invite code](../../docs/quibo/ENGINE-SETUP.md#5-members-and-logins). The password that replaces it is kept in `/data` until you pass a different URL.
- A new machine starts with run agents off.

## Central claims

Set `QUIBO_ENGINE_CENTRAL_DSN` (also read by `quibo-engine-service install`; set it to an empty value and reinstall to turn it off) to let a shared Postgres database grant claims. `QUIBO_ENGINE_DSN` then holds this machine's synced copy of it.

- The copy must start as an empty database; an existing engine database cannot be converted.
- The first start needs the central database. Later, offline launches wait in the outbox.
- Projects and members are created in the central database, not on a copy.
