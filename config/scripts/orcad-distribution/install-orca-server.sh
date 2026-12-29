#!/bin/sh
# User-level standalone Linux server installer for Orca (POSIX sh, no sudo/bash/python3).
#   curl -fsSL https://github.com/stablyai/orca/releases/latest/download/install-orca-server.sh | sh
set -eu

releases_base="${ORCA_RELEASE_BASE_URL:-https://github.com/stablyai/orca/releases}"
requested_version="${ORCA_VERSION:-}"
install_root="${ORCA_INSTALL_DIR:-}"
bin_dir="${ORCA_INSTALL_BIN_DIR:-}"
download_tmp="" staging="" launcher_tmp="" current_tmp_dir=""

fail() { printf 'orca-server install: %s\n' "$1" >&2; exit 1; }
cleanup() {
  [ -z "$download_tmp" ] || rm -rf "$download_tmp"
  [ -z "$staging" ] || rm -rf "$staging"
  [ -z "$launcher_tmp" ] || rm -f "$launcher_tmp"
  [ -z "$current_tmp_dir" ] || rm -rf "$current_tmp_dir"
}
trap 'cleanup' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

while [ "$#" -gt 0 ]; do
  case "$1" in
    --version) [ "$#" -ge 2 ] || fail "--version requires a value."; requested_version="$2"; shift 2 ;;
    --version=*) requested_version="${1#--version=}"; shift ;;
    --install-dir) [ "$#" -ge 2 ] || fail "--install-dir requires a value."; install_root="$2"; shift 2 ;;
    --install-dir=*) install_root="${1#--install-dir=}"; shift ;;
    --bin-dir) [ "$#" -ge 2 ] || fail "--bin-dir requires a value."; bin_dir="$2"; shift 2 ;;
    --bin-dir=*) bin_dir="${1#--bin-dir=}"; shift ;;
    -h | --help) printf 'Usage: install-orca-server.sh [--version <vX.Y.Z>] [--install-dir <dir>] [--bin-dir <dir>]\n'; exit 0 ;;
    *) fail "Unknown option: $1 (run with --help for usage)." ;;
  esac
done

[ "$(id -u)" -ne 0 ] || fail "Refusing to run as root. Run as the non-root user that will run Orca Server."
[ -n "${HOME:-}" ] || fail "HOME must be set."

normalize_dir() {
  d="$1"
  case "$d" in "~" | "~/"*) d="${HOME}${d#"~"}" ;; esac
  case "$d" in /*) ;; *) d="${PWD:-$(pwd)}/${d}" ;; esac
  out=""
  rem="${d#/}"
  while [ -n "$rem" ]; do
    case "$rem" in
      */*) seg="${rem%%/*}"; rem="${rem#*/}" ;;
      *) seg="$rem"; rem="" ;;
    esac
    case "$seg" in
      '' | '.') ;;
      '..') out="${out%/*}" ;;
      *) out="${out}/${seg}" ;;
    esac
  done
  printf '%s' "${out:-/}"
}

install_root="$(normalize_dir "${install_root:-${XDG_DATA_HOME:-$HOME/.local/share}/orca-server}")"
bin_dir="$(normalize_dir "${bin_dir:-${HOME}/.local/bin}")"
[ "$install_root" != / ] && [ "$bin_dir" != / ] || fail "Refusing / as install or bin directory."

while [ "${releases_base%/}" != "$releases_base" ]; do releases_base="${releases_base%/}"; done
case "$releases_base" in *@*) fail "Refusing release base URL with embedded credentials." ;; esac
case "$releases_base" in
  https://*) https_only=true ;;
  http://127.0.0.1/* | http://127.0.0.1:* | http://localhost/* | http://localhost:* | http://\[::1\]/* | http://\[::1\]:*)
    https_only=false ;;
  *) fail "Refusing non-HTTPS release base URL: ${releases_base}" ;;
esac

os="$(uname -s)"
[ "$os" = Linux ] || fail "This installer is for Linux servers only (detected ${os})."
raw_arch="$(uname -m)"
case "$raw_arch" in
  x86_64 | amd64) arch="x64" ;;
  aarch64 | arm64) arch="arm64" ;;
  *) fail "Unsupported Linux architecture: ${raw_arch}. Supported: x86_64 (x64) and aarch64 (arm64)." ;;
esac

if [ -e /etc/NIXOS ] || grep -Eq '^ID="?nixos"?$' /etc/os-release 2>/dev/null; then
  fail "NixOS is not directly supported by the standalone tarball. Run Orca Server inside a glibc FHS environment (such as nix-ld or buildFHSEnv) or a Linux container."
fi
[ ! -f /etc/alpine-release ] || fail "Alpine Linux (musl libc) is not supported. Orca Server requires glibc 2.28 or newer (Ubuntu 20.04+, Debian 10+, RHEL/AlmaLinux 8+)."

ldd_out=""
if command -v ldd >/dev/null 2>&1; then
  ldd_out="$(ldd --version 2>&1 || true)"
  if printf '%s\n' "$ldd_out" | grep -qi 'musl'; then
    fail "musl libc is not supported. Orca Server requires glibc 2.28 or newer (Ubuntu 20.04+, Debian 10+, RHEL/AlmaLinux 8+)."
  fi
fi

glibc_ver=""
if command -v getconf >/dev/null 2>&1; then
  glibc_ver="$(getconf GNU_LIBC_VERSION 2>/dev/null | sed -n 's/.*[[:space:]]\([0-9][0-9]*\.[0-9][0-9]*\).*/\1/p' | head -n 1 || true)"
fi
if [ -z "$glibc_ver" ] && [ -n "$ldd_out" ]; then
  glibc_ver="$(printf '%s\n' "$ldd_out" | head -n 1 | sed -n 's/.*[[:space:]]\([0-9][0-9]*\.[0-9][0-9]*\).*/\1/p' || true)"
fi
if [ -n "$glibc_ver" ]; then
  glibc_major="${glibc_ver%%.*}"
  glibc_minor="${glibc_ver#*.}"
  if [ "$glibc_major" -lt 2 ] || { [ "$glibc_major" -eq 2 ] && [ "$glibc_minor" -lt 28 ]; }; then
    fail "glibc ${glibc_ver} is too old. Orca Server requires glibc 2.28 or newer (Ubuntu 20.04+, Debian 10+, RHEL/AlmaLinux 8+)."
  fi
fi

for tool in tar sha256sum mktemp chmod mv rm ln mkdir; do
  command -v "$tool" >/dev/null 2>&1 || fail "Required command not found: ${tool}"
done
if command -v curl >/dev/null 2>&1; then
  downloader="curl"
elif command -v wget >/dev/null 2>&1; then
  downloader="wget"
  if "$https_only" && ! wget --help 2>&1 | grep -q -- '--https-only'; then
    fail "Installed wget does not support --https-only; install curl or GNU wget to download over HTTPS."
  fi
else
  fail "Either curl or wget is required."
fi

versions_dir="${install_root}/versions"
current_link="${install_root}/current"
wrapper_path="${bin_dir}/orca-ide"
nl='
'
wrapper_head="#!/bin/sh${nl}# Managed by Orca server installer${nl}exec '"
wrapper_tail="' \"\$@\"${nl}"

render_wrapper() {
  quoted_path="$(printf '%sx' "$1" | sed "s/'/'\\\\''/g")"
  printf '%s%s%s' "$wrapper_head" "${quoted_path%x}" "$wrapper_tail"
}

matches_owned_root() {
  [ "$1" = "${2}/current/bin/orca-ide" ] && return 0
  case "$1" in
    "${2}/versions/"*/bin/orca-ide)
      ver_part="${1#"${2}/versions/"}"; ver_part="${ver_part%/bin/orca-ide}"
      case "$ver_part" in '' | */*) return 1 ;; *) return 0 ;; esac ;;
  esac
  return 1
}

is_owned_target() {
  case "$1" in '' | */./* | */../* | */. | */..) return 1 ;; esac
  matches_owned_root "$1" "$install_root" && return 0
  [ -d "$install_root" ] && matches_owned_root "$1" "$(CDPATH='' cd -P -- "$install_root" && pwd)"
}

is_owned_wrapper() {
  [ -e "$1" ] || [ -L "$1" ] || return 0
  if [ -L "$1" ]; then
    link_target="$(readlink "$1" 2>/dev/null || true)"
    case "$link_target" in /*) ;; *) link_target="${bin_dir}/${link_target}" ;; esac
    is_owned_target "$link_target"; return $?
  fi
  [ -f "$1" ] && [ "$(wc -c < "$1" | tr -d '[:space:]')" -le 4096 ] || return 1
  contents="$(cat "$1"; printf x)"; contents="${contents%x}"
  case "$contents" in "${wrapper_head}"*"${wrapper_tail}") ;; *) return 1 ;; esac
  quoted="${contents#"$wrapper_head"}"; quoted="${quoted%"$wrapper_tail"}"
  unquoted="$(printf '%sx' "$quoted" | sed "s/'\\\\''/'/g")"; unquoted="${unquoted%x}"
  [ -n "$unquoted" ] && [ "$(render_wrapper "$unquoted"; printf x)" = "${contents}x" ] && is_owned_target "$unquoted"
}

is_recognized_version_dir() {
  [ -d "$1" ] && [ ! -L "$1" ] || return 1
  [ -f "${1}/.install-complete" ] || [ -f "${1}/bin/orca-ide" ]
}

validate_install_root() {
  if [ -L "$install_root" ]; then
    [ -d "$install_root" ] || fail "${install_root} is a broken symlink. Remove it or pass --install-dir."
  elif [ -e "$install_root" ] && [ ! -d "$install_root" ]; then
    fail "${install_root} exists and is not a directory. Remove it or pass --install-dir."
  fi
  [ -d "$install_root" ] || return 0

  for entry in "$install_root"/* "$install_root"/.[!.]* "$install_root"/..?*; do
    [ -e "$entry" ] || [ -L "$entry" ] || continue
    base="${entry##*/}"
    case "$base" in
      versions)
        [ -d "$entry" ] && [ ! -L "$entry" ] || fail "Refusing to use ${install_root}: 'versions' is not a directory."
        ;;
      current)
        [ -L "$entry" ] || fail "${current_link} exists and is not a symlink. Remove or move it and try again."
        cur_target="$(readlink "$entry" 2>/dev/null || true)"
        case "$cur_target" in
          versions/*)
            cur_slot="${cur_target#versions/}"
            case "$cur_slot" in '' | '.' | '..' | */*) fail "Refusing to use ${install_root}: 'current' points to unrecognized target '${cur_target}'." ;; esac
            ;;
          *) fail "Refusing to use ${install_root}: 'current' points to unrecognized target '${cur_target}'." ;;
        esac
        ;;
      .current-*)
        ;;
      *)
        fail "Refusing to use ${install_root}: contains unrecognized entry '${base}'. Use an empty or dedicated Orca Server directory."
        ;;
    esac
  done

  if [ -d "$versions_dir" ]; then
    for ventry in "$versions_dir"/* "$versions_dir"/.[!.]* "$versions_dir"/..?*; do
      [ -e "$ventry" ] || [ -L "$ventry" ] || continue
      vbase="${ventry##*/}"
      case "$vbase" in
        .staging-*) ;;
        *)
          is_recognized_version_dir "$ventry" || fail "Refusing to use ${install_root}: 'versions/${vbase}' is not a recognized Orca Server installation."
          ;;
      esac
    done
  fi
}

ensure_owned_dir() {
  if [ ! -d "$1" ]; then
    parent_dir="${1%/*}"
    [ -z "$parent_dir" ] || mkdir -p "$parent_dir"
    if (umask 077 && mkdir "$1" 2>/dev/null); then
      chmod 700 "$1"
    elif [ ! -d "$1" ]; then
      fail "Could not create directory: $1"
    fi
  fi
}

validate_install_root
if [ -e "$wrapper_path" ] || [ -L "$wrapper_path" ]; then
  is_owned_wrapper "$wrapper_path" || fail "Refusing to overwrite ${wrapper_path}; it is not managed by Orca Server. Remove it or pass --bin-dir."
fi

resolve_latest_tag() {
  if [ "$downloader" = curl ]; then
    if "$https_only"; then
      effective_url="$(curl -fsSIL --proto '=https' --proto-redir '=https' --tlsv1.2 -o /dev/null -w '%{url_effective}' "${releases_base}/latest")" \
        || fail "Could not resolve latest release from ${releases_base}/latest."
    else
      effective_url="$(curl -fsSIL --proto '=https,http' --proto-redir '=https,http' -o /dev/null -w '%{url_effective}' "${releases_base}/latest")" \
        || fail "Could not resolve latest release from ${releases_base}/latest."
    fi
  else
    if "$https_only"; then
      wget_out="$(wget --https-only --spider --max-redirect=10 -S "${releases_base}/latest" 2>&1)" \
        || fail "Could not resolve latest release from ${releases_base}/latest."
    else
      wget_out="$(wget --spider --max-redirect=10 -S "${releases_base}/latest" 2>&1)" \
        || fail "Could not resolve latest release from ${releases_base}/latest."
    fi
    effective_url="$(printf '%s\n' "$wget_out" | tr -d '\r' | sed -n 's/^[[:space:]]*[Ll]ocation:[[:space:]]*\([^[:space:]]*\).*/\1/p' | tail -n 1)"
  fi
  if "$https_only"; then
    case "$effective_url" in
      https://*) ;;
      //*) fail "Refusing non-HTTPS redirect target while resolving latest release." ;;
      /*) ;;
      *) fail "Refusing non-HTTPS redirect target while resolving latest release." ;;
    esac
  fi
  case "$effective_url" in */tag/*) resolved="${effective_url##*/tag/}" ;; *) fail "Could not determine latest version from redirect URL: ${effective_url}" ;; esac
  resolved="${resolved%%[?#]*}"
  printf '%s' "${resolved%/}"
}

fetch_file() {
  if [ "$downloader" = curl ]; then
    if "$https_only"; then
      http_code="$(curl -sSL --proto '=https' --proto-redir '=https' --tlsv1.2 -w '%{http_code}' "$1" -o "$2")" || return 1
    else
      http_code="$(curl -sSL --proto '=https,http' --proto-redir '=https,http' -w '%{http_code}' "$1" -o "$2")" || return 1
    fi
    case "$http_code" in 2??) return 0 ;; 404) return 44 ;; *) printf 'orca-server install: GET %s returned HTTP %s\n' "$1" "$http_code" >&2; return 1 ;; esac
  else
    if "$https_only"; then
      if wget --https-only -q --server-response "$1" -O "$2" 2>"${2}.headers"; then rm -f "${2}.headers"; return 0; fi
    else
      if wget -q --server-response "$1" -O "$2" 2>"${2}.headers"; then rm -f "${2}.headers"; return 0; fi
    fi
    if grep -q ' 404 ' "${2}.headers" 2>/dev/null; then rm -f "${2}.headers"; return 44; fi
    rm -f "${2}.headers"; return 1
  fi
}

is_complete_install() {
  [ -x "${1}/bin/orca-ide" ] &&
    [ -f "${1}/.install-complete" ] &&
    [ "$(cat "${1}/.install-complete" 2>/dev/null || true)" = "$version" ] &&
    "${1}/bin/orca-ide" --version </dev/null >/dev/null 2>&1
}

tag="${requested_version:-$(resolve_latest_tag)}"
version="${tag#v}"
case "$version" in '' | *..* | */* | *[!0-9A-Za-z.+-]*) fail "Invalid release version: ${tag}" ;; esac
case "$version" in [0-9]*.[0-9]*.[0-9]*) ;; *) fail "Invalid release version: ${tag}" ;; esac
tag="v${version}"

archive="orca-server-linux-${arch}.tar.gz"
slot_name=""
if is_complete_install "${versions_dir}/${version}"; then
  slot_name="${version}"
elif [ -L "$current_link" ]; then
  cur_rel="$(readlink "$current_link" 2>/dev/null || true)"
  case "$cur_rel" in
    versions/*)
      cur_slot="${cur_rel#versions/}"
      case "$cur_slot" in
        '' | '.' | '..' | */*) ;;
        *)
          if is_complete_install "${versions_dir}/${cur_slot}"; then
            slot_name="$cur_slot"
          fi
          ;;
      esac
      ;;
  esac
fi

if [ -n "$slot_name" ]; then
  target_dir="${versions_dir}/${slot_name}"
  printf 'Orca Server %s is already installed at %s.\n' "$version" "$target_dir" >&2
else
  download_tmp="$(mktemp -d)"
  chmod 700 "$download_tmp"
  sums_url="${releases_base}/download/${tag}/orca-server-sha256sums.txt"
  archive_url="${releases_base}/download/${tag}/${archive}"

  printf 'Installing Orca Server %s (%s)...\n' "$version" "$arch" >&2
  fetch_status=0; fetch_file "$sums_url" "${download_tmp}/orca-server-sha256sums.txt" || fetch_status=$?
  [ "$fetch_status" -ne 44 ] || fail "Release ${tag} does not have Linux server artifacts published yet (HTTP 404)."
  [ "$fetch_status" -eq 0 ] || fail "Could not download ${sums_url}."

  archive_re="$(printf '%s' "$archive" | sed 's/\./\\./g')"
  expected_sha="$(tr -d '\r' < "${download_tmp}/orca-server-sha256sums.txt" |
    sed -n "s/^[[:space:]]*\([0-9A-Fa-f]\{64\}\)[[:space:]][[:space:]]*\*\{0,1\}${archive_re}[[:space:]]*$/\1/p" |
    head -n 1 | tr 'A-F' 'a-f')"
  [ -n "$expected_sha" ] || fail "${archive} is not listed in orca-server-sha256sums.txt for ${tag}."

  fetch_status=0; fetch_file "$archive_url" "${download_tmp}/${archive}" || fetch_status=$?
  [ "$fetch_status" -ne 44 ] || fail "Archive ${archive} was not found for release ${tag} (HTTP 404)."
  [ "$fetch_status" -eq 0 ] || fail "Could not download ${archive_url}."

  actual_sha="$(sha256sum "${download_tmp}/${archive}" | cut -d' ' -f1 | tr 'A-F' 'a-f')"
  [ "$actual_sha" = "$expected_sha" ] || fail "SHA-256 mismatch for ${archive}: expected ${expected_sha}, got ${actual_sha}."

  ensure_owned_dir "$install_root"
  ensure_owned_dir "$versions_dir"
  staging="$(mktemp -d "${versions_dir}/.staging-XXXXXX")"
  chmod 700 "$staging"

  extract_dir="${staging}/unpacked"
  mkdir -p "$extract_dir"
  tar -xzf "${download_tmp}/${archive}" -C "$extract_dir" --strip-components=1
  rm -rf "$download_tmp"
  download_tmp=""
  [ -x "${extract_dir}/bin/orca-ide" ] || fail "Archive ${archive} is missing executable bin/orca-ide."
  "${extract_dir}/bin/orca-ide" --version </dev/null >/dev/null || fail "Downloaded Orca Server (${version}) failed its --version smoke check."
  printf '%s\n' "$version" > "${extract_dir}/.install-complete"

  slot_suffix="${staging##*.staging-}"
  slot_name="$version"
  target_dir="${versions_dir}/${slot_name}"
  if [ -e "$target_dir" ] || [ -L "$target_dir" ]; then
    slot_name="${version}-${slot_suffix}"
    target_dir="${versions_dir}/${slot_name}"
    if [ -e "$target_dir" ] || [ -L "$target_dir" ]; then
      fail "Refusing to overwrite existing destination ${target_dir}."
    fi
    mv -T "$extract_dir" "$target_dir" || fail "Could not promote staged installation into ${target_dir}."
  elif ! mv -T "$extract_dir" "$target_dir" 2>/dev/null; then
    if [ -d "${versions_dir}/${version}" ]; then
      slot_name="${version}-${slot_suffix}"
      target_dir="${versions_dir}/${slot_name}"
      [ ! -e "$target_dir" ] && [ ! -L "$target_dir" ] && mv -T "$extract_dir" "$target_dir" \
        || fail "Could not promote staged installation into ${versions_dir}."
    else
      fail "Could not promote staged installation into ${target_dir}."
    fi
  fi
  rm -rf "$staging"
  staging=""
fi

current_tmp_dir="$(mktemp -d "${install_root}/.current-XXXXXX")"
chmod 700 "$current_tmp_dir"
ln -s "versions/${slot_name}" "${current_tmp_dir}/current"
mv -Tf "${current_tmp_dir}/current" "$current_link" || fail "Could not atomically update ${current_link}."
rm -rf "$current_tmp_dir"
current_tmp_dir=""

mkdir -p "$bin_dir"
slot_empty=true
if [ -e "$wrapper_path" ] || [ -L "$wrapper_path" ]; then
  slot_empty=false
  is_owned_wrapper "$wrapper_path" || fail "Refusing to overwrite ${wrapper_path}; it is not managed by Orca Server. Remove it or pass --bin-dir."
fi
launcher_tmp="$(mktemp "${bin_dir}/.orca-ide.XXXXXX")"
render_wrapper "${current_link}/bin/orca-ide" > "$launcher_tmp"
chmod 755 "$launcher_tmp"
if "$slot_empty"; then
  ln "$launcher_tmp" "$wrapper_path" || fail "Could not write ${wrapper_path}; another file appeared at that path."
  rm -f "$launcher_tmp"
else
  mv -f "$launcher_tmp" "$wrapper_path"
fi
launcher_tmp=""

printf '\nInstalled Orca Server %s to %s\nLauncher: %s\n' "$version" "$target_dir" "$wrapper_path"
case ":${PATH:-}:" in
  *":${bin_dir}:"* | *":${bin_dir}/:"*) ;;
  *)
    display_bin="$bin_dir"
    case "$bin_dir" in "${HOME}"/*) display_bin="\$HOME${bin_dir#"$HOME"}" ;; esac
    printf '\n%s is not on your PATH. Add it in your shell profile, for example:\n  export PATH="%s:$PATH"\n' "$bin_dir" "$display_bin" ;;
esac
printf '\nNext steps:\n  orca-ide serve service install\n  orca-ide pair --address <tailscale-ip-or-hostname>\n\nOr run without systemd:\n  orca-ide serve --supervise --pairing-address <tailscale-ip-or-hostname>\n'
