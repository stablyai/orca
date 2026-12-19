# Quibo engine image

Not published and not deployed. Build from the repo root:

```sh
docker build -f docker/quibo-engine/Dockerfile -t quibo-engine .
docker run --network host -v quibo-engine-data:/data \
  -e QUIBO_ENGINE_DSN=postgres://USER:PASSWORD@127.0.0.1:5432/quibo quibo-engine
```

- Configuration is the `QUIBO_ENGINE_*` variables: `DSN` (required), `HOST`, `PORT`, `RUNNER`, `SECRET_NAMES`, `OPTIONS`.
- The API only binds loopback or a Tailscale address, so a published port (`-p`) cannot reach it. Use host networking (Linux).
- `/data` holds the env file, with the DSN and the issued token. Keep it to keep the same machine and token.
- A new machine starts with run agents off.
