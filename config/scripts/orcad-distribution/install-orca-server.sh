#!/bin/sh
# User-level standalone Linux server installer for Orca (POSIX sh, no sudo/bash/python3).
#   curl -fsSL https://github.com/stablyai/orca/releases/latest/download/install-orca-server.sh | sh
set -eu

releases_base="${ORCA_RELEASE_BASE_URL:-https://github.com/stablyai/orca/releases}"
requested_version="${ORCA_VERSION:-}"
install_root="${ORCA_INSTALL_DIR:-}"
bin_dir="${ORCA_INSTALL_BIN_DIR:-}"
staging="" launcher_tmp="" current_tmp=""

fail() { printf 'orca-server install: %s\n' "$1" >&2; exit 1; }
cleanup() {
  [ -z "$staging" ] || rm -rf "$staging"
  [ -z "$launcher_tmp" ] || rm -f "$launcher_tmp"
  [ -z "$current_tmp" ] || rm -f "$current_tmp"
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
  case "$d" in /*) ;; *) d="${PWD}/${d}" ;; esac
  while [ "${d%/}" != "$d" ] && [ "$d" != / ]; do d="${d%/}"; done
  printf '%s' "$d"
}

install_root="$(normalize_dir "${install_root:-${XDG_DATA_HOME:-$HOME/.local/share}/orca-server}")"
bin_dir="$(normalize_dir "${bin_dir:-${HOME}/.local/bin}")"
[ "$install_root" != / ] && [ "$bin_dir" != / ] || fail "Refusing / as install or bin directory."

while [ "${releases_base%/}" != "$releases_base" ]; do releases_base="${releases_base%/}"; done
case "$releases_base" in *@*) fail "Refusing release base URL with credentials: ${releases_base}" ;; esac
case "$releases_base" in
  https://*) curl_proto="=https" ;;
  http://127.0.0.1/* | http://127.0.0.1:* | http://localhost/* | http://localhost:* | http://\[::1\]/* | http://\[::1\]:*)
    curl_proto="=https,http" ;;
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

for tool in tar sha256sum mktemp chmod mv rm; do
  command -v "$tool" >/dev/null 2>&1 || fail "Required command not found: ${tool}"
done
if command -v curl >/dev/null 2>&1; then downloader="curl"
elif command -v wget >/dev/null 2>&1; then downloader="wget"
else fail "Either curl or wget is required."; fi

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

[ ! -e "$current_link" ] || [ -L "$current_link" ] || fail "${current_link} exists and is not a symlink. Remove or move it and try again."
if [ -e "$wrapper_path" ] || [ -L "$wrapper_path" ]; then
  is_owned_wrapper "$wrapper_path" || fail "Refusing to overwrite ${wrapper_path}; it is not managed by Orca Server. Remove it or pass --bin-dir."
fi

resolve_latest_tag() {
  if [ "$downloader" = curl ]; then
    effective_url="$(curl -fsSIL --proto "$curl_proto" -o /dev/null -w '%{url_effective}' "${releases_base}/latest")" \
      || fail "Could not resolve latest release from ${releases_base}/latest."
  else
    wget_out="$(wget --spider --max-redirect=10 -S "${releases_base}/latest" 2>&1)" \
      || fail "Could not resolve latest release from ${releases_base}/latest."
    effective_url="$(printf '%s\n' "$wget_out" | tr -d '\r' | sed -n 's/^[[:space:]]*[Ll]ocation:[[:space:]]*\([^[:space:]]*\).*/\1/p' | tail -n 1)"
  fi
  case "$effective_url" in */tag/*) resolved="${effective_url##*/tag/}" ;; *) fail "Could not determine latest version from redirect URL: ${effective_url}" ;; esac
  resolved="${resolved%%[?#]*}"
  printf '%s' "${resolved%/}"
}

fetch_file() {
  if [ "$downloader" = curl ]; then
    http_code="$(curl -sSL --proto "$curl_proto" -w '%{http_code}' "$1" -o "$2")" || return 1
    case "$http_code" in 2??) return 0 ;; 404) return 44 ;; *) printf 'orca-server install: GET %s returned HTTP %s\n' "$1" "$http_code" >&2; return 1 ;; esac
  else
    if wget -q --server-response "$1" -O "$2" 2>"${2}.headers"; then rm -f "${2}.headers"; return 0; fi
    if grep -q ' 404 ' "${2}.headers" 2>/dev/null; then rm -f "${2}.headers"; return 44; fi
    rm -f "${2}.headers"; return 1
  fi
}

tag="${requested_version:-$(resolve_latest_tag)}"
version="${tag#v}"
case "$version" in '' | *..* | */* | *[!0-9A-Za-z.+-]*) fail "Invalid release version: ${tag}" ;; esac
case "$version" in [0-9]*.[0-9]*.[0-9]*) ;; *) fail "Invalid release version: ${tag}" ;; esac
tag="v${version}"

archive="orca-server-linux-${arch}.tar.gz"
target_dir="${versions_dir}/${version}"
mkdir -p "$versions_dir"
chmod 700 "$install_root" "$versions_dir"

if [ -x "${target_dir}/bin/orca-ide" ] && [ -f "${target_dir}/.install-complete" ] &&
  [ "$(cat "${target_dir}/.install-complete" 2>/dev/null || true)" = "$version" ] &&
  "${target_dir}/bin/orca-ide" --version </dev/null >/dev/null 2>&1; then
  printf 'Orca Server %s is already installed at %s.\n' "$version" "$target_dir" >&2
else
  staging="$(mktemp -d "${versions_dir}/.staging-XXXXXX")"
  chmod 700 "$staging"
  sums_url="${releases_base}/download/${tag}/orca-server-sha256sums.txt"
  archive_url="${releases_base}/download/${tag}/${archive}"

  printf 'Installing Orca Server %s (%s)...\n' "$version" "$arch" >&2
  fetch_status=0; fetch_file "$sums_url" "${staging}/orca-server-sha256sums.txt" || fetch_status=$?
  [ "$fetch_status" -ne 44 ] || fail "Release ${tag} does not have Linux server artifacts published yet (HTTP 404)."
  [ "$fetch_status" -eq 0 ] || fail "Could not download ${sums_url}."

  archive_re="$(printf '%s' "$archive" | sed 's/\./\\./g')"
  expected_sha="$(tr -d '\r' < "${staging}/orca-server-sha256sums.txt" |
    sed -n "s/^[[:space:]]*\([0-9A-Fa-f]\{64\}\)[[:space:]][[:space:]]*\*\{0,1\}${archive_re}[[:space:]]*$/\1/p" |
    head -n 1 | tr 'A-F' 'a-f')"
  [ -n "$expected_sha" ] || fail "${archive} is not listed in orca-server-sha256sums.txt for ${tag}."

  fetch_status=0; fetch_file "$archive_url" "${staging}/${archive}" || fetch_status=$?
  [ "$fetch_status" -ne 44 ] || fail "Archive ${archive} was not found for release ${tag} (HTTP 404)."
  [ "$fetch_status" -eq 0 ] || fail "Could not download ${archive_url}."

  actual_sha="$(sha256sum "${staging}/${archive}" | cut -d' ' -f1 | tr 'A-F' 'a-f')"
  [ "$actual_sha" = "$expected_sha" ] || fail "SHA-256 mismatch for ${archive}: expected ${expected_sha}, got ${actual_sha}."

  extract_dir="${staging}/unpacked"
  mkdir -p "$extract_dir"
  tar -xzf "${staging}/${archive}" -C "$extract_dir" --strip-components=1
  [ -x "${extract_dir}/bin/orca-ide" ] || fail "Archive ${archive} is missing executable bin/orca-ide."
  "${extract_dir}/bin/orca-ide" --version </dev/null >/dev/null || fail "Downloaded Orca Server (${version}) failed its --version smoke check."
  printf '%s\n' "$version" > "${extract_dir}/.install-complete"

  rm -rf "$target_dir"
  mv "$extract_dir" "$target_dir"
  rm -rf "${target_dir}/unpacked" "$staging"
  staging=""
fi

current_tmp="${install_root}/.current-$$.tmp"
rm -f "$current_tmp"
ln -s "versions/${version}" "$current_tmp"
if ! mv -Tf "$current_tmp" "$current_link" 2>/dev/null; then
  rm -f "$current_tmp"
  ln -sfn "versions/${version}" "$current_link"
fi
current_tmp=""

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
