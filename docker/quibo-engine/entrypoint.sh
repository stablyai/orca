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

exec node /app/src/packages/quibo-engine/dist/service/main.js run --env-file "$env_file"
