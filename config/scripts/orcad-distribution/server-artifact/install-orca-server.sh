#!/usr/bin/env bash
# Install/update the official stablyai/orca headless Linux server as an unprivileged user.
# Service lifecycle is delegated to `orca-ide serve service`, not a bespoke systemd unit.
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

for command_name in curl python3 tar sha256sum flock mktemp mv ln; do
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

mkdir -p "$ROOT" "$RELEASES" "$BIN_DIR" "$STATE_DIR/backups"
[[ ! -e $CURRENT || -L $CURRENT ]] || die "Refusing to replace non-symlink $CURRENT"
[[ ! -e $PREVIOUS || -L $PREVIOUS ]] || die "Refusing to replace non-symlink $PREVIOUS"

# Prevent two install/rollback processes racing on version links.
exec 9>"$ROOT/.installer.lock"
flock -n 9 || die 'Another Orca installer is running.'

# Preserve service parameters across updates unless explicitly overridden.
RESTORE_PORT="$PORT"; RESTORE_BIND="$BIND"; RESTORE_PAIR="${PAIR:-$BIND}"
if [[ -f $OPTIONS ]]; then
  mapfile -t saved < "$OPTIONS"
  ((${#saved[@]} == 3)) || die 'Malformed saved service options.'
  RESTORE_PORT="${saved[0]}"; RESTORE_BIND="${saved[1]}"; RESTORE_PAIR="${saved[2]}"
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

if ((SERVICE)); then
  command -v systemctl >/dev/null 2>&1 || die 'systemd is unavailable; use --no-service.'
  systemctl --user show-environment >/dev/null 2>&1 || die 'No systemd user manager; use --no-service.'
  # Official `serve service install` rewrites its unit. Never adopt an unknown unit.
  effective_existing="$(systemctl --user show orca-serve.service -p ExecStart --value 2>/dev/null || true)"
  if [[ -n $effective_existing && ! -f $MARKER ]]; then
    die 'An existing Orca user service is present and not managed by this installer; migrate explicitly.'
  fi
  if [[ -e $UNIT || -L $UNIT ]]; then
    [[ -f $MARKER ]] || die "Existing service $UNIT is not managed by this installer; migrate explicitly."
    [[ $effective_existing == *"$CLI"* ]] || die 'Existing service has a different executable; refusing to replace it.'
  elif [[ -f $MARKER ]]; then
    die 'Previously managed unit disappeared; inspect service before re-installing.'
  fi
elif [[ -f $MARKER ]] && systemctl --user is-active --quiet orca-serve.service 2>/dev/null; then
  die 'Managed Orca service is running; update it without --no-service.'
fi

old_current=''; old_previous=''
[[ ! -L $CURRENT ]] || old_current="$(readlink "$CURRENT")"
[[ ! -L $PREVIOUS ]] || old_previous="$(readlink "$PREVIOUS")"

TMP=''; STAGE=''; TX_STARTED=0; SERVICE_CREATED=0
cleanup() {
  local code=$?
  trap - EXIT
  if ((code != 0 && TX_STARTED)); then
    log 'Activation failed; reverting binary links and attempting to restore service.' >&2
    set +e
    if [[ -n $old_current ]]; then atomic_link "$CURRENT" "$old_current"; else rm -f -- "$CURRENT"; fi
    if [[ -n $old_previous ]]; then atomic_link "$PREVIOUS" "$old_previous"; else rm -f -- "$PREVIOUS"; fi
    if ((SERVICE_CREATED)); then
      "$RELEASES/$target_version/bin/orca-ide" serve service uninstall >/dev/null 2>&1
      rm -f "$MARKER" "$OPTIONS"
    elif ((SERVICE)) && [[ -n $old_current && -f $MARKER ]]; then
      "$CLI" serve service install --command "$CLI" --port "$RESTORE_PORT" --bind "$RESTORE_BIND" --pairing-address "$RESTORE_PAIR" --refuse-public >/dev/null 2>&1
    fi
    log 'Old binary restored; database state was NOT rolled back.' >&2
  fi
  [[ -z $TMP || ! -d $TMP ]] || rm -rf -- "$TMP"
  [[ -z $STAGE || ! -d $STAGE ]] || rm -rf -- "$STAGE"
  exit "$code"
}
trap cleanup EXIT

atomic_link() {
  local destination="$1" value="$2" temp="${1}.new.$$"
  ln -s -- "$value" "$temp"
  mv -Tf -- "$temp" "$destination"
}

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
    mv "$STAGE" "$RELEASES/$target_version"
    STAGE=''
  else
    [[ -z $SHA256_PIN || ( -f $RELEASES/$target_version/.archive-sha256 && $(cat "$RELEASES/$target_version/.archive-sha256") == "$SHA256_PIN" ) ]] || die 'Cached version has no matching SHA256 record.'
    log "v$target_version already downloaded"
  fi
fi

# No-op update must not interrupt agents; initial --no-service to --service does register.
if [[ $old_current == "releases/$target_version" && ( $SERVICE -eq 0 || -f $MARKER ) && $OPTIONS_EXPLICIT == 0 ]]; then
  log "Already using Orca Server v$target_version; no restart"
  exit 0
fi

# Stop an existing managed service before snapshotting its writable profile.
# From this point an error must restore the old service, even if switching never began.
if ((SERVICE)) && [[ -f $MARKER ]]; then
  TX_STARTED=1
  systemctl --user stop orca-serve.service || die 'Cannot stop the existing managed service.'
fi
if [[ -n $old_current && -d $DATA_DIR && $SERVICE -eq 1 ]]; then
  backup="$STATE_DIR/backups/orca-$(date +%Y%m%d-%H%M%S)-$$.tar.gz"
  log "Saving data backup: $backup (contains sensitive credentials; protect it)"
  tar -czf "$backup" -C "$(dirname "$DATA_DIR")" "$(basename "$DATA_DIR")" || die 'Could not back up user data.'
fi
TX_STARTED=1
if [[ -n $old_current && $old_current != "releases/$target_version" ]]; then
  atomic_link "$PREVIOUS" "$old_current"
fi
atomic_link "$CURRENT" "releases/$target_version"

if ((SERVICE)); then
  if [[ ! -f $MARKER ]]; then SERVICE_CREATED=1; fi
  "$CLI" serve service install --command "$CLI" --port "$PORT" --bind "$BIND" --pairing-address "$PAIR" --refuse-public
  # Service install should activate it. Fail/restore on a non-running service.
  systemctl --user is-active --quiet orca-serve.service || die 'Official Orca service failed to start.'
  sleep 1
  systemctl --user is-active --quiet orca-serve.service || die 'Orca user service stopped unexpectedly.'
  printf '%s\n%s\n%s\n' "$PORT" "$BIND" "$PAIR" > "$OPTIONS.new.$$"
  mv -f "$OPTIONS.new.$$" "$OPTIONS"
  : > "$MARKER"
fi

# Make `orca-ide` discoverable without overriding GNOME Orca or another CLI.
if [[ ! -e $BIN_DIR/orca-ide && ! -L $BIN_DIR/orca-ide ]]; then
  ln -s "$CLI" "$BIN_DIR/orca-ide"
elif [[ -L $BIN_DIR/orca-ide && $(readlink "$BIN_DIR/orca-ide") == "$CLI" ]]; then
  :
else
  log "Keeping existing $BIN_DIR/orca-ide (not owned by this installer)"
fi
TX_STARTED=0
log "Orca Server v$target_version installed: $CLI"
if ((SERVICE)); then log 'Service: systemctl --user status orca-serve.service'; fi
if [[ :$PATH: != *":$BIN_DIR:"* ]]; then log "Add $BIN_DIR to PATH to run orca-ide directly"; fi
log 'No automatic background updates; run this script again to update on demand.'
