#!/usr/bin/env bash
# Back up the engine database, update and build the engine, restart its launchd service.
set -euo pipefail

usage="Usage: scripts/quibo-engine-update.sh [--force] [--dry-run]"
label=com.quibo.engine
data_dir="$HOME/Library/Application Support/Quibo Engine"
env_file="${QUIBO_ENGINE_ENV_FILE:-$data_dir/engine.env}"
plist="$HOME/Library/LaunchAgents/$label.plist"
log="$HOME/Library/Logs/Quibo Engine/engine.log"
backup_root="${QUIBO_ENGINE_BACKUP_DIR:-$HOME/quibo-backups}"
done_file="$data_dir/updated-commit"
engine=src/packages/quibo-engine
timeout="${QUIBO_ENGINE_UPDATE_TIMEOUT:-120}"
backup=""

die() {
  echo "Engine update FAILED: $*" >&2
  if [[ -n "$backup" ]]; then echo "Database backup: $backup" >&2; fi
  exit 1
}

# Why: the password goes to pg_dump through the environment, never its arguments.
db_setting() {
  node -e '
    const { readEnvFile } = require(process.argv[1])
    const value = readEnvFile(process.argv[2])[process.argv[3]]
    if (!value) process.exit(0)
    const url = new URL(value)
    const password = url.password ? decodeURIComponent(url.password) : url.searchParams.get("password") || ""
    url.password = ""
    url.searchParams.delete("password")
    process.stdout.write(process.argv[4] === "password" ? password : url.toString())
  ' "$PWD/$engine/dist/service/env-file.js" "$env_file" "$1" "$2"
}

discard_backup() {
  rm -rf "$backup"
  backup=""
  die "$1"
}

dump() {
  local name="$1" dsn="$2" password="$3"
  PGPASSWORD="$password" pg_dump --no-password -Fc -f "$backup/$name.dump" -d "$dsn" &&
    pg_restore --list "$backup/$name.dump" >/dev/null && return 0
  discard_backup "could not back up the $name database. Nothing was changed."
}

back_up() {
  local dsn password central central_password owned
  dsn="$(db_setting QUIBO_ENGINE_DSN url)" && password="$(db_setting QUIBO_ENGINE_DSN password)" ||
    die "cannot read the database address from $env_file. Nothing was changed."
  [[ -n "$dsn" ]] || die "$env_file has no QUIBO_ENGINE_DSN."
  central="$(db_setting QUIBO_ENGINE_CENTRAL_DSN url)" &&
    central_password="$(db_setting QUIBO_ENGINE_CENTRAL_DSN password)" ||
    die "cannot read the central database address from $env_file. Nothing was changed."

  mkdir -p -m 700 "$backup_root"
  backup="$(mktemp -d "$backup_root/engine-$(date +%Y%m%d-%H%M%S).XXXXXX")"
  dump local "$dsn" "$password"
  if [[ -n "$central" ]]; then
    # The engine only migrates a central database it owns, and only an owner can dump it.
    owned="$(PGPASSWORD="$central_password" psql -X -At --no-password -d "$central" -c \
      "SELECT coalesce((SELECT pg_has_role(relowner, 'USAGE') FROM pg_class WHERE oid = to_regclass('schema_migrations')), true)")" ||
      discard_backup "cannot reach the central database. Nothing was changed."
    if [[ "$owned" == t ]]; then
      dump central "$central" "$central_password"
    else
      echo "Central database: this login is a member, so the engine will not migrate it. Not backed up."
    fi
  fi
  echo "Database backup: $backup"
}

# Prints 200 once the new engine accepts its own token; an engine that needs an update answers 426.
connect_status() {
  node -e '
    const root = process.argv[1]
    const { readEnvFile, DEFAULT_PORT } = require(root + "/service/env-file.js")
    const protocol = require(root + "/api/protocol.js")
    const env = readEnvFile(process.argv[2])
    const host = env.QUIBO_ENGINE_HOST || "127.0.0.1"
    const port = env.QUIBO_ENGINE_PORT || DEFAULT_PORT
    fetch(`http://${host.includes(":") ? `[${host}]` : host}:${port}${protocol.CONNECT_PATH}`, {
      headers: {
        authorization: `Bearer ${env.QUIBO_ENGINE_TOKEN}`,
        [protocol.PROTOCOL_HEADER]: String(protocol.PROTOCOL_VERSION)
      },
      signal: AbortSignal.timeout(5000)
    }).then((response) => console.log(response.status), () => console.log("unreachable"))
  ' "$PWD/$engine/dist" "$env_file"
}

service_running() {
  launchctl print "gui/$(id -u)/$label" 2>/dev/null | grep -Eq '^[[:space:]]*state = running$'
}

wait_until_running() {
  local deadline=$((SECONDS + timeout)) status=unreachable
  while ((SECONDS < deadline)); do
    if service_running && status="$(connect_status)" && [[ "$status" == 200 ]]; then
      return 0
    fi
    sleep 2
  done
  echo "Last answer from the engine: $status" >&2
  return 1
}

main() {
  local force=0 dry_run=0 arg
  for arg in "$@"; do
    case "$arg" in
      --force) force=1 ;;
      --dry-run) dry_run=1 ;;
      -h | --help) echo "$usage"; return 0 ;;
      *) echo "$usage" >&2; return 2 ;;
    esac
  done
  cd -P "$(dirname "${BASH_SOURCE[0]}")/.."
  umask 077
  PATH="$PATH:/opt/homebrew/bin"

  local tool
  for tool in git node pnpm pg_dump pg_restore psql launchctl; do
    command -v "$tool" >/dev/null || die "$tool is not on PATH."
  done
  [[ -f "$env_file" ]] || die "no env file at $env_file. Is the service installed?"
  [[ -f "$plist" ]] || die "no service at $plist. Install it first (docs/quibo/INSTALL.md, step 1.3)."
  grep -qF ">$PWD/$engine/dist/service/main.js<" "$plist" ||
    die "the service does not run from this checkout ($PWD)."
  [[ -f "$engine/dist/service/env-file.js" ]] || die "the engine is not built in this checkout."
  [[ "$(git branch --show-current)" == main ]] || die "check out main first."
  [[ -z "$(git status --porcelain)" ]] || die "the checkout has local changes."

  git fetch origin main || die "git fetch failed."
  git merge-base --is-ancestor HEAD origin/main || die "main has commits that are not on origin."
  local target current
  target="$(git rev-parse origin/main)"
  current="$(git rev-parse HEAD)"
  echo "Current: ${current:0:12}"
  echo "New:     ${target:0:12}"
  if ((!force)) && [[ "$current" == "$target" && "$(cat "$done_file" 2>/dev/null)" == "$target" ]] &&
    service_running; then
    echo "The engine is up to date."
    return 0
  fi
  if ((dry_run)); then
    echo "Dry run: would back up the database, update to ${target:0:12}, build and restart $label."
    return 0
  fi

  back_up
  git merge --ff-only "$target" || die "git merge failed."
  pnpm install --frozen-lockfile || die "pnpm install failed. The service was not restarted."
  pnpm --filter '@quibo/engine...' build || die "the build failed. The service was not restarted."
  launchctl kickstart -k "gui/$(id -u)/$label" || die "launchctl could not restart $label."
  wait_until_running || die "the service is not Running after $timeout seconds. See $log"
  echo "$target" >"$done_file"
  echo "Status: Running (${target:0:12})."
}

main "$@"; exit
