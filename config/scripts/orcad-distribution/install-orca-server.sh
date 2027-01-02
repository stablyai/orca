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
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

while [ "$#" -gt 0 ]; do
  case "$1" in
    --version= | --install-dir= | --bin-dir=) fail "${1%=} requires a value." ;;
    --version) [ -n "${2:-}" ] || fail "--version requires a value."; requested_version="$2"; shift 2 ;;
    --version=*) requested_version="${1#--version=}"; shift ;;
    --install-dir) [ -n "${2:-}" ] || fail "--install-dir requires a value."; install_root="$2"; shift 2 ;;
    --install-dir=*) install_root="${1#--install-dir=}"; shift ;;
    --bin-dir) [ -n "${2:-}" ] || fail "--bin-dir requires a value."; bin_dir="$2"; shift 2 ;;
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
case "$releases_base" in
  *://*)
    releases_rest="${releases_base#*://}"
    releases_auth="${releases_rest%%[/?#]*}"
    case "$releases_auth" in *@*) fail "Refusing release base URL with embedded credentials." ;; esac
    ;;
esac
case "$releases_base" in
  https://[!/?#]*) https_only=true ;;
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

for tool in tar sha256sum mktemp chmod mv rm ln mkdir readlink; do
  command -v "$tool" >/dev/null 2>&1 || fail "Required command not found: ${tool}"
done
if command -v curl >/dev/null 2>&1; then
  downloader="curl"
elif command -v wget >/dev/null 2>&1; then
  downloader="wget"
  if ! wget --help 2>&1 | grep -q -- '--max-redirect'; then
    fail "Installed wget does not support --max-redirect; install curl or GNU wget to download safely."
  fi
else
  fail "Either curl or wget is required."
fi

versions_dir="${install_root}/versions"
current_link="${install_root}/current"
wrapper_path="${bin_dir}/orca-ide"
nested_bin_rel=""
nested_bin_top=""
if [ "$bin_dir" = "$install_root" ]; then
  nested_bin_rel="."
else
  case "$bin_dir" in
    "${install_root}/"*)
      nested_bin_rel="${bin_dir#"${install_root}/"}"
      nested_bin_top="${nested_bin_rel%%/*}"
      case "$nested_bin_top" in
        versions | current | .current-*)
          fail "Refusing --bin-dir inside managed Orca Server path: ${bin_dir}"
          ;;
      esac
      ;;
  esac
fi
nl='
'
wrapper_head="#!/bin/sh${nl}# Managed by Orca server installer${nl}exec '"
wrapper_tail="' \"\$@\"${nl}"

shell_quote() {
  quoted_val="$(printf '%sx' "$1" | sed "s/'/'\\\\''/g")"
  printf "'%s'" "${quoted_val%x}"
}

render_wrapper() {
  quoted_path="$(printf '%sx' "$1" | sed "s/'/'\\\\''/g")"
  printf '%s%s%s' "$wrapper_head" "${quoted_path%x}" "$wrapper_tail"
}

is_current_managed_wrapper() {
  [ -f "$1" ] && [ ! -L "$1" ] && [ -r "$1" ] && [ -x "$1" ] || return 1
  [ "$(wc -c < "$1" | tr -d '[:space:]')" -le 4096 ] || return 1
  expected_wrapper="$(render_wrapper "${current_link}/bin/orca-ide"; printf x)"
  actual_wrapper="$(cat "$1"; printf x)"
  [ "$actual_wrapper" = "$expected_wrapper" ]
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

validate_nested_bin_dir() {
  cur_dir="$install_root"
  rem_path="$nested_bin_rel"
  while [ -n "$rem_path" ]; do
    case "$rem_path" in
      */*)
        seg="${rem_path%%/*}"
        rem_path="${rem_path#*/}"
        next_dir="${cur_dir}/${seg}"
        [ -e "$next_dir" ] || [ -L "$next_dir" ] || return 0
        [ -d "$next_dir" ] && [ ! -L "$next_dir" ] \
          || fail "Refusing to use ${install_root}: nested bin path '${next_dir}' is not a directory."
        next_seg="${rem_path%%/*}"
        for nentry in "$next_dir"/* "$next_dir"/.[!.]* "$next_dir"/..?*; do
          [ -e "$nentry" ] || [ -L "$nentry" ] || continue
          nbase="${nentry##*/}"
          [ "$nbase" = "$next_seg" ] \
            || fail "Refusing to use ${install_root}: nested bin path '${next_dir}' contains unrecognized entry '${nbase}'."
        done
        cur_dir="$next_dir"
        ;;
      *)
        target_bin="${cur_dir}/${rem_path}"
        rem_path=""
        [ -e "$target_bin" ] || [ -L "$target_bin" ] || return 0
        [ -d "$target_bin" ] && [ ! -L "$target_bin" ] \
          || fail "Refusing to use ${install_root}: nested bin directory '${target_bin}' is not a directory."
        for bentry in "$target_bin"/* "$target_bin"/.[!.]* "$target_bin"/..?*; do
          [ -e "$bentry" ] || [ -L "$bentry" ] || continue
          bbase="${bentry##*/}"
          if [ "$bbase" = "orca-ide" ]; then
            is_owned_wrapper "$bentry" \
              || fail "Refusing to overwrite ${bentry}; it is not managed by Orca Server. Remove it or pass --bin-dir."
          else
            fail "Refusing to use ${install_root}: nested bin directory '${target_bin}' contains unrecognized entry '${bbase}'."
          fi
        done
        ;;
    esac
  done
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
        if [ "$nested_bin_rel" = "." ] && [ "$base" = "orca-ide" ]; then
          is_owned_wrapper "$entry" \
            || fail "Refusing to overwrite ${entry}; it is not managed by Orca Server. Remove it or pass --bin-dir."
        elif [ -n "$nested_bin_top" ] && [ "$base" = "$nested_bin_top" ]; then
          validate_nested_bin_dir
        else
          fail "Refusing to use ${install_root}: contains unrecognized entry '${base}'. Use an empty or dedicated Orca Server directory."
        fi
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

resolve_redirect_url() {
  cur_url="$1"
  loc="$2"
  case "$loc" in
    '') return 1 ;;
    [Hh][Tt][Tt][Pp][Ss]://[!/?#]*)
      next_url="https://${loc#*://}"
      ;;
    [Hh][Tt][Tt][Pp]://[!/?#]*)
      "$https_only" && return 1
      next_url="http://${loc#*://}"
      ;;
    //*)
      return 1
      ;;
    /*)
      cur_scheme="${cur_url%%://*}"
      cur_rest="${cur_url#*://}"
      cur_auth="${cur_rest%%[/?#]*}"
      [ -n "$cur_auth" ] || return 1
      next_url="${cur_scheme}://${cur_auth}${loc}"
      ;;
    \?*)
      base_no_qf="${cur_url%%[?#]*}"
      next_url="${base_no_qf}${loc}"
      ;;
    *)
      first_seg="${loc%%[/?#]*}"
      case "$first_seg" in *:*) return 1 ;; esac
      base_no_qf="${cur_url%%[?#]*}"
      base_rest="${base_no_qf#*://}"
      case "$base_rest" in
        */*) next_url="${base_no_qf%/*}/${loc}" ;;
        *) next_url="${base_no_qf}/${loc}" ;;
      esac
      ;;
  esac
  next_rest="${next_url#*://}"
  next_auth="${next_rest%%[/?#]*}"
  case "$next_auth" in '' | *@*) return 1 ;; esac
  if "$https_only"; then
    case "$next_url" in
      https://[!/?#]*) ;;
      *) return 1 ;;
    esac
  fi
  printf '%s' "$next_url"
}

wget_follow_hops() {
  mode="$1"
  cur_url="$2"
  out_file="${3:-}"
  hops=0
  while :; do
    if "$https_only"; then
      case "$cur_url" in
        https://[!/?#]*) ;;
        *)
          printf 'orca-server install: Refusing non-HTTPS URL.\n' >&2
          return 1
          ;;
      esac
    fi

    wget_rc=0
    if [ "$mode" = spider ]; then
      wget_hdrs="$(wget --spider -nv --server-response --max-redirect=0 "$cur_url" 2>&1)" || wget_rc=$?
    else
      wget -nv --server-response --max-redirect=0 "$cur_url" -O "$out_file" 2>"${out_file}.headers" || wget_rc=$?
      wget_hdrs="$(cat "${out_file}.headers" 2>/dev/null || true)"
      rm -f "${out_file}.headers"
    fi

    http_code="$(printf '%s\n' "$wget_hdrs" | tr -d '\r' | sed -n 's/^[[:space:]]*HTTP\/[0-9.][0-9.]*[[:space:]][[:space:]]*\([0-9][0-9][0-9]\).*/\1/p' | tail -n 1)"
    loc="$(printf '%s\n' "$wget_hdrs" | tr -d '\r' | sed -n 's/^[[:space:]]*[Ll][Oo][Cc][Aa][Tt][Ii][Oo][Nn]:[[:space:]]*\([^[:space:]]*\).*/\1/p' | head -n 1)"

    case "$http_code" in
      301 | 302 | 303 | 307 | 308)
        [ "$mode" != download ] || rm -f "$out_file"
        [ -n "$loc" ] || { printf 'orca-server install: Redirect from %s missing Location header.\n' "$cur_url" >&2; return 1; }
        hops=$((hops + 1))
        if [ "$hops" -gt 10 ]; then
          printf 'orca-server install: Too many redirects while fetching %s.\n' "$2" >&2
          return 1
        fi
        next_url="$(resolve_redirect_url "$cur_url" "$loc")" || {
          printf 'orca-server install: Refusing non-HTTPS redirect target.\n' >&2
          return 1
        }
        cur_url="$next_url"
        continue
        ;;
      2??)
        if [ "$wget_rc" -ne 0 ]; then
          [ "$mode" != download ] || rm -f "$out_file"
          return 1
        fi
        if [ "$mode" = spider ]; then
          printf '%s' "$cur_url"
        fi
        return 0
        ;;
      404)
        [ "$mode" != download ] || rm -f "$out_file"
        return 44
        ;;
      *)
        [ "$mode" != download ] || rm -f "$out_file"
        [ -z "$http_code" ] || printf 'orca-server install: GET %s returned HTTP %s\n' "$cur_url" "$http_code" >&2
        return 1
        ;;
    esac
  done
}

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
    effective_url="$(wget_follow_hops spider "${releases_base}/latest")" \
      || fail "Could not resolve latest release from ${releases_base}/latest."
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
    wget_follow_hops download "$1" "$2"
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
  if ! ln -T "$launcher_tmp" "$wrapper_path" 2>/dev/null; then
    is_current_managed_wrapper "$wrapper_path" \
      || fail "Could not write ${wrapper_path}; another file appeared at that path."
  fi
  rm -f "$launcher_tmp"
else
  mv -Tf "$launcher_tmp" "$wrapper_path" || fail "Could not update ${wrapper_path}."
fi
launcher_tmp=""

current_tmp_dir="$(mktemp -d "${install_root}/.current-XXXXXX")"
chmod 700 "$current_tmp_dir"
ln -s "versions/${slot_name}" "${current_tmp_dir}/current"
mv -Tf "${current_tmp_dir}/current" "$current_link" || fail "Could not atomically update ${current_link}."
rm -rf "$current_tmp_dir"
current_tmp_dir=""

printf '\nInstalled Orca Server %s to %s\nLauncher: %s\n' "$version" "$target_dir" "$wrapper_path"
case ":${PATH:-}:" in
  *":${bin_dir}:"* | *":${bin_dir}/:"*) ;;
  *)
    case "$bin_dir" in
      "${HOME}"/*)
        home_rel="${bin_dir#"$HOME"}"
        case "$home_rel" in
          *[!A-Za-z0-9_./+-]*) path_expr="\"\$HOME\"$(shell_quote "$home_rel"):\"\$PATH\"" ;;
          *) path_expr="\"\$HOME${home_rel}:\$PATH\"" ;;
        esac
        ;;
      *)
        path_expr="$(shell_quote "$bin_dir"):\"\$PATH\""
        ;;
    esac
    printf '\n%s is not on your PATH. Add it in your shell profile, for example:\n  export PATH=%s\n' "$bin_dir" "$path_expr" ;;
esac
printf '\nNext steps:\n  orca-ide serve service install\n  orca-ide pair --address <tailscale-ip-or-hostname>\n\nOr run without systemd:\n  orca-ide serve --supervise --pairing-address <tailscale-ip-or-hostname>\n'
