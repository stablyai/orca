#!/bin/sh
# Turns the container environment into the mode-600 env file the service reads.
set -eu
umask 077
env_file=/data/engine.env
: "${QUIBO_ENGINE_DSN:?QUIBO_ENGINE_DSN is required}"

# Keep the token issued on an earlier start so clients stay connected.
token=
if [ -f "$env_file" ]; then
  token=$(sed -n 's/^QUIBO_ENGINE_TOKEN=//p' "$env_file")
fi

# Redeeming an invite replaces the password in the env file, so keep that until a new URL is given.
given_file=/data/central-dsn.sha256
given=$(printf '%s' "${QUIBO_ENGINE_CENTRAL_DSN:-}" | sha256sum)
if [ -f "$env_file" ] && [ -f "$given_file" ] && [ "$given" = "$(cat "$given_file")" ]; then
  QUIBO_ENGINE_CENTRAL_DSN=$(sed -n 's/^QUIBO_ENGINE_CENTRAL_DSN=//p' "$env_file")
fi

{
  for key in DSN CENTRAL_DSN HOST PORT RUNNER SECRET_NAMES OPTIONS; do
    name="QUIBO_ENGINE_$key"
    eval "value=\${$name:-}"
    [ -n "$value" ] || continue
    if [ "$(printf '%s' "$value" | wc -l)" -ne 0 ]; then
      echo "$name cannot contain a line break" >&2
      exit 1
    fi
    printf '%s=%s\n' "$name" "$value"
  done
  if [ -n "$token" ]; then
    printf 'QUIBO_ENGINE_TOKEN=%s\n' "$token"
  fi
} >"$env_file.new"
mv "$env_file.new" "$env_file"
printf '%s\n' "$given" >"$given_file"

exec node /app/src/packages/quibo-engine/dist/service/main.js run --env-file "$env_file"
