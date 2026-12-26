#!/usr/bin/env bash
# Install/update the official stablyai/orca headless Linux server as an unprivileged user.
# Use the official Orca service renderer without letting it overwrite a live unit.
set -Eeuo pipefail
umask 077

ROOT="${ORCA_SERVER_HOME:-$HOME/.local/opt/orca-server}"
BIN_DIR="${ORCA_BIN_DIR:-$HOME/.local/bin}"
DATA_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/orca"
STATE_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/orca-server-installer"
RELEASES="$ROOT/releases"
CURRENT="$ROOT/current"
PREVIOUS="$ROOT/previous"
CLI="$CURRENT/bin/orca-ide"
# Match the Linux path written by Orca's service installer.
UNIT="$HOME/.config/systemd/user/orca-serve.service"
MARKER="$ROOT/.managed-service"
OPTIONS="$ROOT/.service-options"

VERSION=latest
ACTION=install
SERVICE=1
SHA256_PIN="${ORCA_EXPECTED_SHA256:-}"
PORT="${ORCA_PORT:-6768}"
BIND="${ORCA_BIND:-127.0.0.1}"
PAIR="${ORCA_PAIRING_ADDRESS:-}"
OPTIONS_EXPLICIT=0
PORT_SET=0; BIND_SET=0; PAIR_SET=0

log() { printf '[orca-server] %s\n' "$*"; }
die() { printf '[orca-server] error: %s\n' "$*" >&2; exit 1; }
usage() {
  cat <<'EOF'
Install or update Orca Headless Server (Linux x86_64/aarch64, no sudo).

Usage:
  bash install-orca-server.sh                         # latest + user service
  bash install-orca-server.sh --version 1.4.278        # specific published version
  bash install-orca-server.sh --no-service             # install CLI only
  bash install-orca-server.sh --bind 100.64.1.20 --pairing-address 100.64.1.20
  bash install-orca-server.sh --rollback               # binary rollback
  bash install-orca-server.sh --list | --status

Flags:
  --version VERSION         latest (default), 1.4.278 or v1.4.278
  --no-service              do not install or restart the systemd user service
  --port PORT               service port (default 6768)
  --bind IP                 literal listen IP (default 127.0.0.1)
  --pairing-address HOST    advertised private IP or hostname (default: bind IP)
  --sha256 HEX              independently pin the downloaded archive SHA256
  --rollback                switch back to the previous installed binary
  --list, --status          inspect installed versions/status

Variables:
  ORCA_SERVER_HOME         default ~/.local/opt/orca-server
  ORCA_BIN_DIR             default ~/.local/bin
  ORCA_EXPECTED_SHA256     alternative to --sha256

Existing /opt installs or custom services are NEVER migrated or overwritten.
The service is bound to localhost by default. For remote access, explicitly
choose a private IP and keep the network protected (e.g. Tailscale/SSH).
EOF
}

while (($#)); do
  case "$1" in
    --version) (($# >= 2)) || die 'Missing --version argument'; VERSION="$2"; shift 2 ;;
    --no-service) SERVICE=0; shift ;;
    --port) (($# >= 2)) || die 'Missing --port argument'; PORT="$2"; OPTIONS_EXPLICIT=1; PORT_SET=1; shift 2 ;;
    --bind) (($# >= 2)) || die 'Missing --bind argument'; BIND="$2"; OPTIONS_EXPLICIT=1; BIND_SET=1; shift 2 ;;
    --pairing-address) (($# >= 2)) || die 'Missing --pairing-address argument'; PAIR="$2"; OPTIONS_EXPLICIT=1; PAIR_SET=1; shift 2 ;;
    --sha256) (($# >= 2)) || die 'Missing --sha256 argument'; SHA256_PIN="$2"; shift 2 ;;
    --rollback) ACTION=rollback; shift ;;
    --list) ACTION=list; shift ;;
    --status) ACTION=status; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die "Unknown argument: $1" ;;
  esac
done

[[ $(uname -s) == Linux ]] || die 'Only Linux is supported.'
[[ $(id -u) -ne 0 ]] || die 'Do not run as root; this is a user-level installer.'
[[ $ROOT == /* && $BIN_DIR == /* ]] || die 'Install paths must be absolute.'
[[ $ROOT != *$'\n'* && $ROOT != *'%'* ]] || die 'Install root contains unsupported systemd characters.'
[[ $SHA256_PIN == '' || $SHA256_PIN =~ ^[0-9a-fA-F]{64}$ ]] || die 'SHA256 pin must be exactly 64 hexadecimal characters.'
SHA256_PIN="${SHA256_PIN,,}"
[[ $PORT =~ ^[0-9]{1,5}$ ]] || die 'Port must be 1-65535.'
((10#$PORT > 0 && 10#$PORT <= 65535)) || die 'Port must be 1-65535.'

for command_name in curl python3 tar sha256sum flock mktemp mv ln timeout realpath stat; do
  command -v "$command_name" >/dev/null 2>&1 || die "Missing required command: $command_name"
done

# Only literal IPv4 / IPv6 can be used to bind. Pairing may advertise a hostname.
python3 - "$BIND" "${PAIR:-$BIND}" <<'PY' || die 'Invalid bind IP or pairing address.'
import ipaddress, re, sys
bind, pair = sys.argv[1:]
try:
    ipaddress.ip_address(bind)
except ValueError:
    sys.exit(1)
if pair in ('0.0.0.0', '::') or not re.fullmatch(r'[A-Za-z0-9_.:\-]{1,253}', pair):
    sys.exit(1)
PY
[[ -n $PAIR ]] || PAIR="$BIND"

case "$(uname -m)" in
  x86_64) ARCH=x64 ;;
  aarch64) ARCH=arm64 ;;
  *) die "Unsupported Linux architecture: $(uname -m)" ;;
esac

# Server archive targets glibc >= 2.28 (not Alpine/musl).
LIBC="$(getconf GNU_LIBC_VERSION 2>/dev/null || true)"
[[ $LIBC =~ ^glibc\ ([0-9]+)\.([0-9]+) ]] || die 'Requires glibc >= 2.28 (musl is unsupported).'
(( ${BASH_REMATCH[1]} > 2 || ( ${BASH_REMATCH[1]} == 2 && ${BASH_REMATCH[2]} >= 28 ) )) || die 'Requires glibc >= 2.28.'

if [[ $ACTION == list || $ACTION == status ]]; then
  if [[ -L $CURRENT && -x $CLI ]]; then "$CLI" --version; else log 'No active user installation.'; fi
  if [[ $ACTION == list && -d $RELEASES ]]; then
    find "$RELEASES" -mindepth 1 -maxdepth 1 -type d ! -name '.stage.*' -printf '%f\n' | sort -V
    [[ ! -L $CURRENT ]] || log "Current: $(readlink "$CURRENT")"
    [[ ! -L $PREVIOUS ]] || log "Previous: $(readlink "$PREVIOUS")"
  elif [[ $ACTION == status && -x $CLI ]]; then
    "$CLI" serve service status || true
  fi
  exit 0
fi

if ((SERVICE)); then
  # Pin the same default profile for both the service manager and the readiness probe.
  config_home="$(realpath -m -- "$(dirname -- "$DATA_DIR")")"
  DATA_DIR="$config_home/orca"
  [[ -z ${ORCA_USER_DATA_PATH:-} || $(realpath -m -- "$ORCA_USER_DATA_PATH") == "$(realpath -m -- "$DATA_DIR")" ]] ||
    die 'Custom ORCA_USER_DATA_PATH is not supported by service mode; use the default profile.'
  export XDG_CONFIG_HOME="$config_home"
  export ORCA_USER_DATA_PATH="$DATA_DIR"
  unset ORCA_PAIRING_CODE ORCA_REMOTE_PAIRING ORCA_ENVIRONMENT
fi
mkdir -p "$ROOT" "$RELEASES" "$BIN_DIR" "$STATE_DIR/backups"
[[ ! -e $CURRENT || -L $CURRENT ]] || die "Refusing to replace non-symlink $CURRENT"
[[ ! -e $PREVIOUS || -L $PREVIOUS ]] || die "Refusing to replace non-symlink $PREVIOUS"

# Prevent two install/rollback processes racing on version links.
exec 9>"$ROOT/.installer.lock"
flock -n 9 || die 'Another Orca installer is running.'

# Established services keep their configuration, including direct user edits.
if ((SERVICE)) && [[ -f $MARKER && ! -f $OPTIONS ]]; then
  die 'Managed service options are missing; inspect this installation before updating.'
fi
if [[ -f $OPTIONS ]]; then
  mapfile -t saved < "$OPTIONS"
  ((${#saved[@]} == 3)) || die 'Malformed saved service options.'
  if ((SERVICE)) && [[ -f $MARKER ]] &&
    { { ((PORT_SET)) && [[ $PORT != "${saved[0]}" ]]; } ||
      { ((BIND_SET)) && [[ $BIND != "${saved[1]}" ]]; } ||
      { ((PAIR_SET)) && [[ $PAIR != "${saved[2]}" ]]; }; }; then
    die 'Network flags are for first install; change an established service through systemd.'
  fi
  ((PORT_SET)) || PORT="${saved[0]}"
  ((BIND_SET)) || BIND="${saved[1]}"
  ((PAIR_SET)) || PAIR="${saved[2]}"
fi
# Validate saved options as rigorously as CLI input.
[[ $PORT =~ ^[0-9]{1,5}$ ]] && ((10#$PORT > 0 && 10#$PORT <= 65535)) || die 'Invalid saved port.'
python3 - "$BIND" "$PAIR" <<'PY' || die 'Invalid saved network settings.'
import ipaddress, re, sys
ipaddress.ip_address(sys.argv[1]); assert sys.argv[2] not in ('0.0.0.0','::')
assert re.fullmatch(r'[A-Za-z0-9_.:\-]{1,253}', sys.argv[2])
PY

UNIT_ID=''; UNIT_HASH=''
if ((SERVICE)); then
  command -v systemctl >/dev/null 2>&1 || die 'systemd is unavailable; use --no-service.'
  systemctl --user show-environment >/dev/null 2>&1 || die 'No systemd user manager; use --no-service.'
  mkdir -p "$(dirname -- "$UNIT")"
  # All install roots share this service and must hold the same lock through cleanup.
  exec 8>"$(dirname -- "$UNIT")/.orca-serve-installer.lock"
  flock -n 8 || die 'Another installer is configuring the Orca user service.'
  load_state="$(systemctl --user show orca-serve.service -p LoadState --value)" ||
    [[ $load_state == not-found ]] || die 'Could not inspect existing Orca service.'
  effective_existing=''
  if [[ $load_state != not-found ]]; then
    effective_existing="$(systemctl --user show orca-serve.service -p FragmentPath --value)" ||
      die 'Could not inspect existing Orca service.'
    [[ -n $effective_existing ]] || die 'Existing Orca service has no unit file; inspect it before installing.'
  fi
  if [[ -e $UNIT || -L $UNIT || -n $effective_existing ]]; then
    [[ -f $MARKER && -f $UNIT && ! -L $UNIT && $effective_existing -ef $UNIT ]] ||
      die 'Existing Orca service is not managed by this installer; migrate explicitly.'
    UNIT_ID="$(stat -c '%d:%i' -- "$UNIT")"
    UNIT_HASH="$(sha256sum < "$UNIT")"
    effective_command="$(systemctl --user show orca-serve.service -p ExecStart --value)"
    [[ $effective_command == *"path=$CLI ;"* ]] ||
      die 'Existing service has a different executable; refusing to replace it.'
    effective_env="$(systemctl --user show orca-serve.service -p Environment --value)"
    python3 - "$DATA_DIR" "$effective_env" <<'PYENV' ||
import os, shlex, sys
paths = [entry.split("=", 1)[1] for entry in shlex.split(sys.argv[2])
         if entry.startswith("ORCA_USER_DATA_PATH=")]
sys.exit(not (len(paths) == 1 and os.path.isabs(paths[0]) and
              os.path.realpath(paths[0]) == os.path.realpath(sys.argv[1])))
PYENV
      die 'Managed service uses a different profile; rerun with its original XDG_CONFIG_HOME.'
  elif [[ -f $MARKER ]]; then
    die 'Previously managed unit disappeared; inspect service before re-installing.'
  fi
elif [[ -f $MARKER ]]; then
  die 'This installation owns a service; update it without --no-service.'
fi

old_current=''; old_previous=''
[[ ! -L $CURRENT ]] || old_current="$(readlink "$CURRENT")"
[[ ! -L $PREVIOUS ]] || old_previous="$(readlink "$PREVIOUS")"

TMP=''; STAGE=''; TX_DIR=''; UNIT_STAGE=''; TX_STARTED=0; EXISTING_SERVICE=0
UNIT_PUBLISH_ATTEMPTED=0; START_ATTEMPTED=0; ENABLE_ATTEMPTED=0
WAS_ACTIVE=0; LAUNCHER_CREATED=0; OPTIONS_CREATED=0

same_unit() {
  [[ -n $UNIT_ID && -f $UNIT && ! -L $UNIT ]] &&
    [[ "$(stat -c '%d:%i' -- "$UNIT")" == "$UNIT_ID" &&
       "$(sha256sum < "$UNIT")" == "$UNIT_HASH" ]]
}

same_loaded_unit() {
  local fragment
  same_unit || return 1
  fragment="$(systemctl --user show orca-serve.service -p FragmentPath --value)" || return 1
  [[ $fragment -ef $UNIT ]]
}
service_ready() {
  local status cgroup
  systemctl --user is-active --quiet orca-serve.service || return 1
  cgroup="$(systemctl --user show orca-serve.service -p ControlGroup --value)" || return 1
  [[ -n $cgroup ]] || return 1
  status="$(timeout 3 "$CLI" status --json 2>/dev/null)" || return 1
  # Require the profile's ready runtime to belong to this unit, not another Orca instance.
  python3 - "$cgroup" "$status" <<'PYSTATUS'
import json, sys
from pathlib import Path
try:
    result = json.loads(sys.argv[2])['result']
    runtime, pid = result['runtime'], result['app']['pid']
    if runtime['state'] != 'ready' or runtime['reachable'] is not True or type(pid) is not int or pid <= 0:
        sys.exit(1)
    groups = Path(f'/proc/{pid}/cgroup').read_text().splitlines()
    sys.exit(not any(line.split(':', 2)[-1] == sys.argv[1] for line in groups))
except (KeyError, TypeError, ValueError, OSError):
    sys.exit(1)
PYSTATUS
}

wait_ready() {
  local deadline=$((SECONDS + 30))
  while ((SECONDS < deadline)); do
    if service_ready; then return 0; fi
    sleep 1
  done
  return 1
}

atomic_link() {
  local destination="$1" value="$2" temp
  temp="$(mktemp -d -- "${destination}.new.XXXXXXXX")" || return 1
  if ! ln -s -- "$value" "$temp/link" || ! mv -Tf -- "$temp/link" "$destination"; then
    rm -f -- "$temp/link"
    rmdir -- "$temp"
    return 1
  fi
  rmdir -- "$temp" || true
}

restore_link() {
  if [[ -n $2 ]]; then atomic_link "$1" "$2"; else rm -f -- "$1"; fi
}

cleanup() {
  local code=$? links_ok=1 unit_ok=1
  trap - EXIT
  if ((code != 0 && TX_STARTED)); then
    set +e
    log 'Activation failed; attempting recovery. User data is not rolled back.' >&2
    if ((START_ATTEMPTED)); then
      if same_loaded_unit; then systemctl --user stop orca-serve.service || unit_ok=0
      else unit_ok=0; fi
    fi
    if ((LAUNCHER_CREATED)); then rm -f -- "$BIN_DIR/orca-ide"; fi
    restore_link "$CURRENT" "$old_current" || links_ok=0
    restore_link "$PREVIOUS" "$old_previous" || links_ok=0
    if ((links_ok)); then
      log 'Previous binary links restored.' >&2
    else
      log 'Recovery failed: inspect current and previous binary links.' >&2
    fi
    if ((EXISTING_SERVICE && WAS_ACTIVE)); then
      if ((links_ok)) && same_loaded_unit && systemctl --user start orca-serve.service && wait_ready; then
        log 'Previous Orca service is ready.' >&2
      else
        unit_ok=0
      fi
    elif ((UNIT_PUBLISH_ATTEMPTED)); then
      if same_unit; then
        if ((ENABLE_ATTEMPTED)); then
          systemctl --user disable orca-serve.service || unit_ok=0
        fi
        if same_unit; then
          rm -f -- "$UNIT" && systemctl --user daemon-reload || unit_ok=0
        else
          unit_ok=0
        fi
      elif [[ -e $UNIT || -L $UNIT ]]; then
        log 'A different Orca service unit is present; leaving it untouched.' >&2
        unit_ok=0
      fi
      if ((OPTIONS_CREATED)); then rm -f -- "$OPTIONS" || unit_ok=0; fi
    fi
    if ((SERVICE && !unit_ok)); then
      log 'Service recovery incomplete; inspect systemctl --user status orca-serve.service.' >&2
    fi
  fi
  [[ -z $TMP || ! -d $TMP ]] || rm -rf -- "$TMP"
  [[ -z $STAGE || ! -d $STAGE ]] || rm -rf -- "$STAGE"
  [[ -z $UNIT_STAGE || ! -f $UNIT_STAGE ]] || rm -f -- "$UNIT_STAGE"
  [[ -z $TX_DIR || ! -d $TX_DIR ]] || rm -rf -- "$TX_DIR"
  exit "$code"
}
trap cleanup EXIT

if [[ $ACTION == rollback ]]; then
  [[ -L $PREVIOUS ]] || die 'No previous version available.'
  target_link="$(readlink "$PREVIOUS")"
  [[ $target_link =~ ^releases/([0-9]+\.[0-9]+\.[0-9]+)$ ]] || die 'Invalid previous version link.'
  target_version="${BASH_REMATCH[1]}"
  [[ -x $RELEASES/$target_version/bin/orca-ide ]] || die 'Previous executable is missing.'
else
  VERSION="${VERSION#v}"
  [[ $VERSION == latest || $VERSION =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die 'Invalid release version.'
  TMP="$(mktemp -d)"
  if [[ $VERSION == latest ]]; then api='https://api.github.com/repos/stablyai/orca/releases/latest';
  else api="https://api.github.com/repos/stablyai/orca/releases/tags/v$VERSION"; fi
  curl -fsSL --retry 3 --connect-timeout 15 -H 'Accept: application/vnd.github+json' "$api" -o "$TMP/release.json"
  asset="orca-server-linux-$ARCH.tar.gz"
  # API digest is preferred; older releases can fall back to the release's sums file.
  release_fields="$(python3 - "$TMP/release.json" "$asset" <<'PY'
import json, re, sys
release, filename = sys.argv[1:]
data = json.load(open(release, encoding='utf-8'))
tag = data.get('tag_name', '')
if data.get('draft') or data.get('prerelease') or not re.fullmatch(r'v\d+\.\d+\.\d+', tag):
    sys.exit('Not a stable release')
assets = [a for a in data.get('assets', []) if a.get('name') == filename]
if len(assets) != 1:
    sys.exit('Expected exactly one official Linux Server asset')
a = assets[0]
url = a.get('browser_download_url', '')
if url != f'https://github.com/stablyai/orca/releases/download/{tag}/{filename}':
    sys.exit('Unexpected asset URL')
print('\t'.join([tag[1:], url, a.get('digest') or '-']))
PY
)" || die 'Could not resolve Orca release asset.'
  IFS=$'\t' read -r target_version asset_url digest <<<"$release_fields"
  [[ $VERSION == latest || $VERSION == "$target_version" ]] || die 'Release version mismatch.'

  if [[ ! -x $RELEASES/$target_version/bin/orca-ide ]]; then
    [[ ! -e $RELEASES/$target_version && ! -L $RELEASES/$target_version ]] ||
      die "Incomplete cached release at $RELEASES/$target_version; inspect and move it aside before retrying."
    log "Downloading Orca Server v$target_version ($ARCH)"
    curl -fL --retry 3 --connect-timeout 15 "$asset_url" -o "$TMP/$asset"
    if [[ $digest =~ ^sha256:([[:xdigit:]]{64})$ ]]; then
      expected="${BASH_REMATCH[1]}"
    else
      sums_url="https://github.com/stablyai/orca/releases/download/v${target_version}/orca-server-sha256sums.txt"
      curl -fL --retry 3 --connect-timeout 15 "$sums_url" -o "$TMP/SHA256SUMS"
      expected="$(python3 - "$TMP/SHA256SUMS" "$asset" <<'PY'
import re, sys
path, name = sys.argv[1:]
lines = open(path, encoding='utf-8').read().splitlines()
matching = [m.group(1) for line in lines if (m := re.fullmatch(r'([0-9a-fA-F]{64})\s+\*?'+re.escape(name), line))]
if len(matching) != 1:
    sys.exit('Missing/ambiguous official checksum')
print(matching[0])
PY
)" || die 'Cannot verify release checksum.'
    fi
    if [[ -n $SHA256_PIN && ${expected,,} != "${SHA256_PIN,,}" ]]; then
      die 'Release checksum does not match independently pinned --sha256.'
    fi
    (cd "$TMP" && printf '%s  %s\n' "$expected" "$asset" | sha256sum --check --status -) || die 'Archive SHA256 mismatch.'

    # Archive members and symlink targets must stay inside the extracted prefix.
    python3 - "$TMP/$asset" <<'PY' || die 'Unsafe tar archive; refusing to extract.'
import posixpath, sys, tarfile
with tarfile.open(sys.argv[1], 'r:gz') as archive:
    for member in archive:
        parts = [p for p in member.name.split('/') if p not in ('', '.')]
        if member.name.startswith('/') or '..' in parts or not parts:
            raise SystemExit('Unsafe archive member path')
        relative = '/'.join(parts[1:])
        if member.isdev() or member.isfifo():
            raise SystemExit('Special file in archive')
        if member.issym():
            if member.linkname.startswith('/'):
                raise SystemExit('Absolute symlink')
            result = posixpath.normpath(posixpath.join(posixpath.dirname(relative), member.linkname))
            if result == '..' or result.startswith('../'):
                raise SystemExit('Escaping symlink')
        if member.islnk():
            # Headless releases should not need hard links; disallow tricky targets.
            raise SystemExit('Hard link not allowed')
PY
    STAGE="$(mktemp -d "$RELEASES/.stage.XXXXXXXX")"
    tar -xzf "$TMP/$asset" -C "$STAGE" --strip-components=1 --no-same-owner --no-same-permissions
    [[ -x $STAGE/bin/orca-ide ]] || die 'Missing server CLI in archive.'
    actual="$("$STAGE/bin/orca-ide" --version)" || die 'New CLI failed version check.'
    [[ $actual == *"$target_version"* ]] || die "New binary version mismatch: $actual"
    printf '%s\n' "${expected,,}" > "$STAGE/.archive-sha256"
    mv -T -- "$STAGE" "$RELEASES/$target_version"
    STAGE=''
  else
    [[ -z $SHA256_PIN || ( -f $RELEASES/$target_version/.archive-sha256 && $(cat "$RELEASES/$target_version/.archive-sha256") == "$SHA256_PIN" ) ]] || die 'Cached version has no matching SHA256 record.'
    log "v$target_version already downloaded"
  fi
fi

# No-op update must not interrupt agents; initial --no-service to --service does register.
if [[ $old_current == "releases/$target_version" && $OPTIONS_EXPLICIT == 0 ]] &&
  { ((SERVICE == 0)) || { [[ -f $MARKER ]] && service_ready; }; }; then
  log "Already using Orca Server v$target_version; no restart"
  exit 0
fi

if ((SERVICE)) && [[ -f $MARKER ]]; then
  same_loaded_unit || die 'Orca service changed while preparing the update; leaving it untouched.'
  active_state="$(systemctl --user show orca-serve.service -p ActiveState --value)" ||
    die 'Cannot inspect the managed service state.'
  case "$active_state" in
    active|reloading|activating) WAS_ACTIVE=1 ;;
    inactive|failed) ;;
    *) die 'Managed service is changing state; retry once it has settled.' ;;
  esac
  EXISTING_SERVICE=1
  TX_STARTED=1
  systemctl --user stop orca-serve.service || die 'Cannot stop the existing managed service.'
fi
if [[ -n $old_current && -d $DATA_DIR && $SERVICE -eq 1 ]]; then
  profile="$(realpath -e -- "$DATA_DIR")" || die 'Could not resolve the Orca profile.'
  backup="$STATE_DIR/backups/orca-$(date +%Y%m%d-%H%M%S)-$$.tar.gz"
  log "Saving data backup: $backup (contains sensitive credentials; protect it)"
  if ! tar -czf "$backup" -C "$profile" --transform='flags=rh;s,^\.$,orca,;s,^\./,orca/,' .; then
    rm -f -- "$backup"
    die 'Could not back up user data.'
  fi
fi
TX_STARTED=1
if [[ -n $old_current && $old_current != "releases/$target_version" ]]; then
  atomic_link "$PREVIOUS" "$old_current"
fi
atomic_link "$CURRENT" "releases/$target_version"

if ((SERVICE)); then
  if ((! EXISTING_SERVICE)); then
    TX_DIR="$(mktemp -d -- "$ROOT/.activate.XXXXXXXX")"
    printf '%s\n%s\n%s\n' "$PORT" "$BIND" "$PAIR" > "$TX_DIR/options"
    plan="$(timeout 10 "$CLI" serve service install --dry-run --json --command "$CLI" \
      --port "$PORT" --bind "$BIND" --pairing-address "$PAIR" --refuse-public)" ||
      die 'The selected release could not plan service setup; use --no-service on a separate install root.'
    UNIT_STAGE="$(mktemp -- "${UNIT}.new.XXXXXXXX")"
    python3 - "$UNIT" "$UNIT_STAGE" "$plan" <<'PYPLAN' || die 'The selected CLI returned an unexpected service plan.'
import json, sys
try:
    plan = json.loads(sys.argv[3])['result']
    if not (plan['dryRun'] is True and plan['unitPath'] == sys.argv[1] and
            plan['name'] == 'orca-serve.service' and plan['manager'] == 'systemd' and
            isinstance(plan['content'], str) and plan['content']):
        sys.exit(1)
    with open(sys.argv[2], 'w', encoding='utf-8') as file:
        file.write(plan['content'])
except (KeyError, TypeError, ValueError, OSError):
    sys.exit(1)
PYPLAN
    UNIT_ID="$(stat -c '%d:%i' -- "$UNIT_STAGE")"
    UNIT_HASH="$(sha256sum < "$UNIT_STAGE")"
    UNIT_PUBLISH_ATTEMPTED=1
    # Create atomically from the same directory, never replace a concurrent install.
    ln -T -- "$UNIT_STAGE" "$UNIT" || die 'Orca service appeared during installation; refusing to replace it.'
    same_unit && systemctl --user daemon-reload || die 'Could not load the new Orca service.'
  fi
  same_loaded_unit || die 'Orca service changed before activation; leaving it untouched.'
  # Match serve service install: allow an explicit activation to retry a crashed build.
  # The healthy same-version no-op above leaves this profile state alone.
  rm -f -- "$DATA_DIR/serve-supervisor-brake.json" || die 'Could not reset the Orca supervisor crash brake.'
  START_ATTEMPTED=1
  systemctl --user start orca-serve.service || die 'Could not start the Orca service.'
  wait_ready || die 'The new Orca runtime did not become ready.'
fi

# Make `orca-ide` discoverable without overriding GNOME Orca or another CLI.
if [[ ! -e $BIN_DIR/orca-ide && ! -L $BIN_DIR/orca-ide ]]; then
  ln -s "$CLI" "$BIN_DIR/orca-ide"
  LAUNCHER_CREATED=1
elif [[ -L $BIN_DIR/orca-ide && $(readlink "$BIN_DIR/orca-ide") == "$CLI" ]]; then
  :
else
  log "Keeping existing $BIN_DIR/orca-ide (not owned by this installer)"
fi
if ((SERVICE)); then
  same_loaded_unit || die 'Orca service changed before activation committed.'
  if ((! EXISTING_SERVICE)); then
    ENABLE_ATTEMPTED=1
    systemctl --user enable orca-serve.service || die 'Could not enable the Orca service.'
    mv -Tf -- "$TX_DIR/options" "$OPTIONS"
    OPTIONS_CREATED=1
    : > "$MARKER"
  fi
fi
TX_STARTED=0
log "Orca Server v$target_version installed: $CLI"
if ((SERVICE)); then log 'Service: systemctl --user status orca-serve.service'; fi
if [[ :$PATH: != *":$BIN_DIR:"* ]]; then log "Add $BIN_DIR to PATH to run orca-ide directly"; fi
log 'No automatic background updates; run this script again to update on demand.'
