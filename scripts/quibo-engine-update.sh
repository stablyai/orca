#!/usr/bin/env bash
# Update the engine's launchd service: build, back up, migrate, restart, check. --dry-run only reports.
set -euo pipefail

usage="Usage: scripts/quibo-engine-update.sh [--checkout <folder>] [--branch <name>] [--dry-run | --force | --rollback <backup folder>]"
label="${QUIBO_ENGINE_LABEL:-com.quibo.engine}"
env_file="${QUIBO_ENGINE_ENV_FILE:-$HOME/Library/Application Support/Quibo Engine/engine.env}"
plist="$HOME/Library/LaunchAgents/$label.plist"
log=""
backup_root="${QUIBO_ENGINE_BACKUP_DIR:-$HOME/quibo-backups}"
done_file="$(dirname "$env_file")/updated-commit"
engine=src/packages/quibo-engine
host=src/packages/process-host
timeout="${QUIBO_ENGINE_UPDATE_TIMEOUT:-120}"
script="${BASH_SOURCE[0]:-}"
branch=main
dry_run=0
blocked=0
backup=""
work=""
undo_to=""
can_roll_back=0

die() {
  echo "Engine update FAILED: $*" >&2
  if ((can_roll_back)); then
    print_rollback >&2
  elif [[ -n "$backup" ]]; then
    echo "Backup: $backup" >&2
  fi
  exit 1
}

# A dry run lists every reason the real run would refuse; the real run stops at the first.
refuse() {
  ((dry_run)) || die "$1"
  echo "BLOCKED: $1"
  blocked=1
}

print_rollback() {
  if grep -qx central "$backup/migrated"; then
    echo "No automatic rollback: this update migrated the central database, which other computers use."
    echo "Backup: $backup. Restore by hand: docs/quibo/ENGINE-BACKUP-RESTORE.md"
    return 0
  fi
  echo "To go back to the previous engine:"
  printf '  bash %q --checkout %q --branch %q --rollback %q\n' "$backup/quibo-engine-update.sh" "$PWD" "$branch" "$backup"
  if [[ -s "$backup/migrated" ]]; then
    echo "  This also restores the database backup; anything the engine saved since is only kept in a new dump."
  fi
}

cleanup() {
  local code=$?
  trap - EXIT
  if [[ -n "$undo_to" ]]; then
    echo "Putting back the previous engine (${undo_to:0:12})." >&2
    # Its dump must never be restored over what the engine saves from now on.
    : >"$backup/used"
    if put_back_code "$undo_to" "$backup"; then
      echo "The checkout and build are as before. The service was not restarted." >&2
    else
      echo "Could not put everything back; the previous build is in $backup." >&2
    fi
  fi
  if [[ -n "$work" ]]; then
    if [[ -e "$work/checkout" ]]; then git worktree remove --force "$work/checkout" || true; fi
    rm -rf "$work"
  fi
  exit "$code"
}

# Why: the password goes to the PostgreSQL tools through the environment, never their arguments.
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

local_dsn="" local_password="" central_dsn="" central_password="" central_owned=f

read_databases() {
  local_dsn="$(db_setting QUIBO_ENGINE_DSN url)" && local_password="$(db_setting QUIBO_ENGINE_DSN password)" &&
    central_dsn="$(db_setting QUIBO_ENGINE_CENTRAL_DSN url)" &&
    central_password="$(db_setting QUIBO_ENGINE_CENTRAL_DSN password)" ||
    die "cannot read the database addresses from $env_file. Nothing was changed."
  [[ -n "$local_dsn" ]] || die "$env_file has no QUIBO_ENGINE_DSN."
}

read_only_query() {
  PGPASSWORD="$2" PGCONNECT_TIMEOUT=10 PGOPTIONS="-c default_transaction_read_only=on" \
    psql -X -At --no-password -v ON_ERROR_STOP=1 -d "$1" -c "$3"
}

schema_version() {
  local found
  found="$(read_only_query "$1" "$2" "SELECT to_regclass('schema_migrations') IS NOT NULL")" || return 1
  if [[ "$found" != t ]]; then
    echo 0
    return 0
  fi
  read_only_query "$1" "$2" 'SELECT coalesce(max(version), 0) FROM schema_migrations'
}

# Prints "status commit schema" from /connect, with - for what the engine does not report (before Q-384).
connect_answer() {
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
    }).then(async (response) => {
      const body = await response.json().catch(() => ({}))
      const commit = /^[0-9a-f]{40}$/.test(body.engine?.commit) ? body.engine.commit : "-"
      console.log(response.status, commit, Number.isInteger(body.schemaVersion) ? body.schemaVersion : "-")
    }).catch(() => console.log("unreachable - -"))
  ' "$PWD/$engine/dist" "$env_file"
}

# Prints "commit builtAt" of the build on disk, or nothing without a stamp.
build_stamp() {
  node -e '
    try {
      const stamp = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))
      if (/^[0-9a-f]{40}$/.test(stamp.commit)) console.log(stamp.commit, stamp.builtAt || "")
    } catch {}
  ' "$PWD/$engine/dist/build-info.json"
}

# Other services on this build get the new code at their next restart, and migrate then without a backup.
warn_other_services() {
  local file
  for file in "$HOME"/Library/LaunchAgents/*.plist; do
    if [[ "$file" != "$plist" ]] && grep -qF ">$PWD/$engine/dist/service/main.js<" "$file"; then
      echo "WARNING:  $(basename "$file" .plist) also runs from this checkout. This script does not back it up, migrate or restart it;"
      echo "          it gets the $1 code at its next restart."
    fi
  done
}

service_pid() {
  launchctl print "gui/$(id -u)/$label" 2>/dev/null |
    awk '$1 == "state" && $3 == "running" { up = 1 } $1 == "pid" && !pid { pid = $3 } END { if (up) print pid }'
}

# $1: pid before the restart; $2: commit and $3: schema the engine must report, or - for any.
wait_until_running() {
  local deadline=$((SECONDS + timeout)) pid answer=unreachable status commit schema
  while ((SECONDS < deadline)); do
    pid="$(service_pid)" || pid=""
    if [[ -n "$pid" && "$pid" != "$1" ]] && answer="$(connect_answer)"; then
      read -r status commit schema <<<"$answer"
      if [[ "$status" == 200 && ("$2" == - || "$commit" == "$2") && ("$3" == - || "$schema" == "$3") ]]; then
        return 0
      fi
    fi
    sleep 2
  done
  echo "Last answer (status, build, schema): $answer. Expected: 200 $2 $3" >&2
  return 1
}

migrations_at() {
  git -C "$2" ls-tree --name-only "$1" "$engine/migrations/" | sed -n 's#.*/\([0-9].*\.sql\)$#\1#p' | sort
}

pending_local=""
pending_central=""

list_pending() {
  echo
  echo "Pending migrations, $1 database (schema $2):"
  if [[ -n "$3" ]]; then sed 's/^/  /' <<<"$3"; else echo "  none"; fi
}

check_migrations() {
  local names version
  names="$(migrations_at "$1" "$2")"
  [[ -n "$names" ]] || die "the target has no engine migrations."
  if version="$(schema_version "$local_dsn" "$local_password")"; then
    ((version <= $(grep -c . <<<"$names"))) || refuse "the local database (schema $version) is newer than the target."
    pending_local="$(awk -v version="$version" '$0 + 0 > version' <<<"$names")"
    list_pending local "$version" "$pending_local"
  else
    refuse "cannot reach the local database, so its pending migrations are unknown."
  fi
  [[ -n "$central_dsn" ]] || return 0
  if version="$(schema_version "$central_dsn" "$central_password")" &&
    central_owned="$(read_only_query "$central_dsn" "$central_password" \
      "SELECT coalesce((SELECT pg_has_role(relowner, 'USAGE') FROM pg_class WHERE oid = to_regclass('schema_migrations')), true)")"; then
    ((version <= $(grep -c . <<<"$names"))) || refuse "the central database (schema $version) is newer than the target."
    pending_central="$(awk -v version="$version" '$0 + 0 > version' <<<"$names")"
    list_pending central "$version" "$pending_central"
    if [[ "$central_owned" != t && -n "$pending_central" ]]; then
      refuse "this login cannot migrate the central database. Its owner must update first."
    fi
  else
    refuse "cannot reach the central database, so its pending migrations are unknown."
  fi
}

# A bare repository that borrows this checkout's objects, so fetching writes nothing here.
fetch_aside() {
  local objects
  objects="$(cd "$(git rev-parse --git-path objects)" && pwd -P)"
  git init -q --bare "$work/repo"
  echo "$objects" >"$work/repo/objects/info/alternates"
  git -C "$work/repo" update-ref refs/heads/current "$(git rev-parse HEAD)"
  git -C "$work/repo" fetch -q --no-tags "$(git remote get-url origin)" +refs/heads/main:refs/heads/target
}

# $1: checked-out commit; $2: target; $3: repository that has both.
report() {
  local stamp built answer status running commits base="$1"
  stamp="$(build_stamp)"
  answer="$(connect_answer)" || answer="unreachable - -"
  read -r status running _ <<<"$answer"
  echo "Service:  $label, $([[ -n "$(service_pid)" ]] && echo running || echo "not running"), from $PWD"
  echo "Current:  $(git log -1 --format='%h %cs %s' --abbrev=12 "$1")"
  if [[ -n "$stamp" ]]; then
    read -r base built <<<"$stamp"
    echo "Build:    ${base:0:12}${built:+, built $built}"
  else
    built="$(date -r "$engine/dist/service/main.js" '+%Y-%m-%d %H:%M')"
    echo "Build:    no stamp (built before Q-384); main.js written $built"
  fi
  if [[ "$running" != - ]]; then
    base="$running"
    echo "/connect: $status, build ${running:0:12}"
  else
    echo "/connect: $status, build not reported"
  fi
  echo "Target:   $(git -C "$3" log -1 --format='%h %cs %s' --abbrev=12 "$2")"
  warn_other_services new
  git -C "$3" cat-file -e "$base^{commit}" 2>/dev/null || base="$1"
  echo
  echo "Engine commits ${base:0:12}..${2:0:12}:"
  commits="$(git -C "$3" --no-pager log --oneline --no-decorate "$base..$2" -- "$engine")"
  sed 's/^/  /' <<<"${commits:-none}"
}

print_steps() {
  cat <<STEPS

The real run would, in this order:
  1. git fetch origin main
  2. Build ${1:0:12} in a temporary worktree; stop here if that fails:
       git worktree add --detach <temporary folder> ${1:0:12}
       pnpm install --frozen-lockfile --ignore-scripts --filter '@quibo/engine...'
       pnpm --filter '@quibo/engine...' build
  3. Back up to a new folder in $backup_root:
       pg_dump -Fc of the local database$([[ "$central_owned" == t ]] && echo ", and of the central database")
       cp -Rp $engine/dist $host/dist
  4. Update this checkout; put everything back if any of these fails:
       git merge --ff-only ${1:0:12}
       pnpm install --frozen-lockfile
       pnpm --filter '@quibo/engine...' build
  5. Run the pending migrations ($(printf '%s\n%s\n' "$pending_central" "$pending_local" | grep -c . || true))
  6. launchctl kickstart -k gui/$(id -u)/$label
  7. Wait up to $timeout seconds for a new process whose /connect reports the new schema, and the
     new build if it has a stamp (Q-384)
  8. Print the rollback command
STEPS
}

build_aside() {
  echo "Building ${1:0:12} in a temporary worktree."
  git -c core.hooksPath=/dev/null worktree add -q --detach "$work/checkout" "$1" &&
    (
      cd "$work/checkout" &&
        pnpm install --frozen-lockfile --ignore-scripts --filter '@quibo/engine...' &&
        pnpm --config.verify-deps-before-run=false --filter '@quibo/engine...' build &&
        [[ -f "$engine/dist/service/main.js" ]]
    ) || die "the target does not build. Nothing was changed."
}

dump() {
  PGPASSWORD="$2" pg_dump --no-password -Fc -f "$3" -d "$1" && pg_restore --list "$3" >/dev/null && return 0
  rm -f "$3"
  return 1
}

discard_backup() {
  rm -rf "$backup"
  backup=""
  die "$1 Nothing was changed."
}

back_up() {
  mkdir -p -m 700 "$backup_root"
  backup="$(mktemp -d "$backup_root/engine-$(date +%Y%m%d-%H%M%S).XXXXXX")"
  dump "$local_dsn" "$local_password" "$backup/local.dump" ||
    discard_backup "could not back up the local database."
  if [[ "$central_owned" == t ]]; then
    dump "$central_dsn" "$central_password" "$backup/central.dump" ||
      discard_backup "could not back up the central database."
  elif [[ -n "$central_dsn" ]]; then
    echo "Central database: this login is a member, so the engine will not migrate it. Not backed up."
  fi
  cp -Rp "$engine/dist" "$backup/engine-dist" && cp -Rp "$host/dist" "$backup/host-dist" &&
    cp "$script" "$backup/quibo-engine-update.sh" && echo "$1" >"$backup/commit" &&
    echo "$2" >"$backup/target" && : >"$backup/migrated" || discard_backup "could not save the current build."
  echo "Backup: $backup"
}

put_back_dist() {
  rm -rf "$2/.dist-restore" "$2/.dist-replaced"
  cp -Rp "$1" "$2/.dist-restore" || return 1
  if [[ -e "$2/dist" ]]; then mv "$2/dist" "$2/.dist-replaced" || return 1; fi
  mv "$2/.dist-restore" "$2/dist" && rm -rf "$2/.dist-replaced"
}

# The saved dist goes last: pnpm install rebuilds some packages.
put_back_code() {
  git reset -q --keep "$1" && pnpm install --frozen-lockfile &&
    put_back_dist "$2/engine-dist" "$engine" && put_back_dist "$2/host-dist" "$host"
}

migrate() {
  node -e '
    const { readEnvFile } = require(process.argv[1] + "/service/env-file.js")
    const { createDatabase } = require(process.argv[1] + "/db/index.js")
    const db = createDatabase({ config: { dsn: readEnvFile(process.argv[2])[process.argv[3]] } }, process.argv[4])
    db.migrate().then(() => db.close()).catch((error) => {
      console.error(error.message)
      process.exit(1)
    })
  ' "$PWD/$engine/dist" "$env_file" "$2" "$1"
}

# Recorded before it runs, so a rollback never misses a migration.
run_migrations() {
  # An interrupt here could not tell whether the migration was committed.
  trap '' INT TERM HUP
  if [[ "$central_owned" == t && -n "$pending_central" ]]; then
    echo central >>"$backup/migrated"
    migrate central QUIBO_ENGINE_CENTRAL_DSN || die "the central migrations failed. No database was changed."
    # From here the previous engine no longer fits the database, so the new code stays.
    undo_to=""
    can_roll_back=1
  fi
  if [[ -n "$pending_local" ]]; then
    echo local >>"$backup/migrated"
    migrate local QUIBO_ENGINE_DSN || die "the local migrations failed. The local database was not changed."
  fi
  undo_to=""
  can_roll_back=1
  trap 'exit 130' INT TERM HUP
}

update() {
  local current target count stamp commit=- pid
  current="$(git rev-parse HEAD)"
  if ((dry_run)); then
    fetch_aside || die "cannot read origin/main."
    target="$(git -C "$work/repo" rev-parse refs/heads/target)"
    git -C "$work/repo" merge-base --is-ancestor "$current" "$target" || refuse "$branch has commits that are not on origin/main."
    report "$current" "$target" "$work/repo"
    check_migrations "$target" "$work/repo"
  else
    git fetch origin main || die "git fetch failed."
    target="$(git rev-parse origin/main)"
    git merge-base --is-ancestor "$current" "$target" || die "$branch has commits that are not on origin/main."
    report "$current" "$target" .
    check_migrations "$target" .
  fi
  if ((!force)) && [[ "$current" == "$target" && -z "$pending_local$pending_central" ]] &&
    [[ "$(cat "$done_file" 2>/dev/null)" == "$target" && -n "$(service_pid)" ]]; then
    echo
    echo "The engine is up to date."
    return 0
  fi
  if ((dry_run)); then
    print_steps "$target"
    echo
    if ((blocked)); then
      echo "Dry run: nothing was changed. The real run would refuse; see BLOCKED above."
      return 1
    fi
    echo "Dry run: nothing was changed."
    return 0
  fi

  build_aside "$target"
  back_up "$current" "$target"
  undo_to="$current"
  git merge --ff-only "$target" || die "git merge failed."
  pnpm install --frozen-lockfile || die "pnpm install failed."
  pnpm --filter '@quibo/engine...' build || die "the build failed."
  run_migrations

  count="$(migrations_at "$target" . | grep -c .)"
  if stamp="$(build_stamp)" && [[ -n "$stamp" ]]; then commit="$target"; fi
  pid="$(service_pid)"
  launchctl kickstart -k "gui/$(id -u)/$label" || die "launchctl could not restart $label."
  wait_until_running "$pid" "$commit" "$count" || die "the new engine did not answer as expected in $timeout seconds. See $log"
  echo "$target" >"$done_file"
  echo "Status: Running (${target:0:12}, schema $count)."
  if [[ "$commit" == - ]]; then echo "This build has no stamp, so only the restart and the schema were checked."; fi
  print_rollback
}

restore_local_database() {
  local sql="$work/restore.sql" kept
  kept="$backup/before-rollback-$(date +%Y%m%d-%H%M%S).dump"
  dump "$local_dsn" "$local_password" "$kept" || return 1
  echo "The database as it was before this rollback: $kept"
  # A plain restore would leave behind what the migrations added.
  {
    echo 'DROP SCHEMA public CASCADE; CREATE SCHEMA public;'
    echo 'ALTER SCHEMA public OWNER TO pg_database_owner; GRANT USAGE ON SCHEMA public TO PUBLIC;'
    echo "COMMENT ON SCHEMA public IS 'standard public schema';"
    pg_restore -f - "$backup/local.dump"
  } >"$sql" || return 1
  PGPASSWORD="$local_password" PGOPTIONS="-c client_min_messages=warning" psql -X -q --no-password --single-transaction -v ON_ERROR_STOP=1 \
    -d "$local_dsn" -f "$sql" >/dev/null
}

roll_back() {
  local commit target current waited=0
  backup="$(cd "$1" 2>/dev/null && pwd -P)" || die "no backup folder at $1."
  [[ -f "$backup/commit" && -f "$backup/target" && -f "$backup/migrated" && -d "$backup/engine-dist" && -d "$backup/host-dist" ]] ||
    die "$backup is not a complete backup of this script."
  [[ ! -e "$backup/used" ]] || die "that update was already undone. Roll back the latest update instead."
  commit="$(cat "$backup/commit")"
  target="$(cat "$backup/target")"
  current="$(git rev-parse HEAD)"
  [[ "$current" == "$target" || "$current" == "$commit" ]] ||
    die "the checkout was updated again since this backup. Roll back the latest update first."
  if grep -qx central "$backup/migrated"; then
    die "that update also migrated the central database, which other computers use. Restore it by hand (docs/quibo/ENGINE-BACKUP-RESTORE.md)."
  fi

  warn_other_services previous
  put_back_code "$commit" "$backup" || die "could not put back the previous code. The service was not stopped; run this again."
  launchctl bootout "gui/$(id -u)/$label" 2>/dev/null || true
  while launchctl print "gui/$(id -u)/$label" >/dev/null 2>&1; do
    ((waited < 60)) || die "the service does not stop."
    sleep 1
    waited=$((waited + 1))
  done
  if grep -qx local "$backup/migrated"; then
    restore_local_database || die "could not restore the database; it was left as it was. The service is stopped; run this again."
  fi
  rm -f "$done_file"
  : >"$backup/used"
  launchctl bootstrap "gui/$(id -u)" "$plist" || die "launchctl could not start $label."
  wait_until_running "" - - || die "the previous engine did not answer in $timeout seconds. See $log"
  echo "Rolled back to ${commit:0:12}. Status: Running."
}

main() {
  local force=0 rollback="" checkout=""
  while (($#)); do
    case "$1" in
      --force) force=1 ;;
      --dry-run) dry_run=1 ;;
      --checkout | --branch | --rollback)
        if [[ -z "${2:-}" ]]; then echo "$usage" >&2; return 2; fi
        case "$1" in
          --checkout) checkout="$2" ;;
          --branch) branch="$2" ;;
          --rollback) rollback="$2" ;;
        esac
        shift
        ;;
      -h | --help) echo "$usage"; return 0 ;;
      *) echo "$usage" >&2; return 2 ;;
    esac
    shift
  done
  if [[ -n "$rollback" ]] && ((dry_run || force)); then echo "$usage" >&2; return 2; fi
  [[ -f "$script" ]] || die "run this script from a file."
  script="$(cd "$(dirname "$script")" && pwd -P)/$(basename "$script")"
  if [[ -n "$rollback" ]]; then rollback="$(cd "$rollback" 2>/dev/null && pwd -P)" || die "no such backup folder."; fi
  cd -P "${checkout:-$(dirname "$script")/..}" || die "no checkout at $checkout."
  umask 077
  PATH="$PATH:/opt/homebrew/bin"

  local tool
  for tool in git node pnpm pg_dump pg_restore psql launchctl; do
    command -v "$tool" >/dev/null || die "$tool is not on PATH."
  done
  # Why: even git status rewrites the index unless told not to.
  if ((dry_run)); then export GIT_OPTIONAL_LOCKS=0; fi
  [[ -f "$env_file" ]] || die "no env file at $env_file. Is the service installed?"
  [[ -f "$plist" ]] || die "no service at $plist. Install it first (docs/quibo/INSTALL.md, step 1.3)."
  log="$(plutil -extract StandardErrorPath raw "$plist" 2>/dev/null)" || log="the log in $plist"
  grep -qF ">$PWD/$engine/dist/service/main.js<" "$plist" ||
    die "the service does not run from this checkout ($PWD). Use --checkout."
  [[ -f "$engine/dist/service/env-file.js" ]] || die "the engine is not built in this checkout."
  [[ "$(git branch --show-current)" == "$branch" ]] || refuse "the checkout is not on branch $branch. Check it out, or name the service's branch with --branch."
  [[ -z "$(git status --porcelain)" ]] || refuse "the checkout has local changes."

  trap cleanup EXIT
  trap 'exit 130' INT TERM HUP
  work="$(mktemp -d "${TMPDIR:-/tmp}/quibo-engine-update.XXXXXX")"
  work="$(cd "$work" && pwd -P)"
  read_databases
  if [[ -n "$rollback" ]]; then roll_back "$rollback"; else update; fi
}

main "$@"; exit
