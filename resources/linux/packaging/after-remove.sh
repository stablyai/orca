#!/bin/bash
# Remove only our install-owned symlink; preserve any unrelated /usr/bin/orca-ide.
set -e

# RPM passes an instance count; dpkg passes the package lifecycle action.
case "${1-}" in
  0 | remove | purge) ;;
  *) exit 0 ;;
esac

link="/usr/bin/orca-ide"

if [ -L "$link" ]; then
  target="$(readlink "$link" || true)"
  case "$target" in
    /opt/Orca/*|/opt/orca-ide/*|/opt/orca/*)
      rm -f "$link"
      ;;
  esac
fi

MANAGED_REPO_MARKER="# Managed by Orca"

is_trusted_dir() {
  local target="$1"
  local parent grandparent
  parent="$(dirname "$target")"
  grandparent="$(dirname "$parent")"
  [ -d "$grandparent" ] && [ ! -L "$grandparent" ] && [ -O "$grandparent" ] &&
    [ -d "$parent" ] && [ ! -L "$parent" ] && [ -O "$parent" ] &&
    [ -d "$target" ] && [ ! -L "$target" ] && [ -O "$target" ]
}

safe_remove_file() {
  local target="$1"
  local parent
  parent="$(dirname "$target")"
  is_trusted_dir "$parent" || return 1
  if [ -f "$target" ] && [ ! -L "$target" ]; then
    rm -f "$target" && return 0
  fi
  return 1
}

safe_remove_managed_repo_file() {
  local target="$1"
  local parent
  parent="$(dirname "$target")"
  is_trusted_dir "$parent" || return 1
  if [ -f "$target" ] && [ ! -L "$target" ] && grep -Fqx "$MANAGED_REPO_MARKER" "$target" 2>/dev/null; then
    rm -f "$target" && return 0
  fi
  return 1
}

normalize_local_path() {
  local p="$1" resolved=""
  if resolved="$(readlink -f -- "$p" 2>/dev/null || realpath -- "$p" 2>/dev/null)" && [ -n "$resolved" ]; then
    printf '%s\n' "$resolved"
    return 0
  fi
  while :; do
    case "$p" in
      *//*) p="${p%%//*}/${p#*//}" ;;
      */./*) p="${p%%/./*}/${p#*/./}" ;;
      */.) p="${p%/.}" ;;
      *) break ;;
    esac
  done
  printf '%s\n' "${p:-/}"
}

file_references_keyring() {
  local file="$1" keyring="$2" base norm_keyring token candidate
  [ -r "$file" ] || return 0
  grep -Fq "$keyring" "$file" 2>/dev/null && return 0
  base="${keyring##*/}"
  grep -Fq "$base" "$file" 2>/dev/null || return 1
  norm_keyring="$(normalize_local_path "$keyring")"
  while IFS= read -r token; do
    case "$token" in *"$base") ;; *) continue ;; esac
    case "$token" in
      file://localhost/*) candidate="/${token#file://localhost/}" ;;
      file:///*) candidate="/${token#file:///}" ;;
      file:/*) candidate="/${token#file:/}" ;;
      *://*) continue ;;
      *:/*) candidate="/${token#*:/}" ;;
      /*) candidate="$token" ;;
      *) continue ;;
    esac
    [ "$(normalize_local_path "$candidate")" = "$norm_keyring" ] && return 0
  done <<EOF
$(awk -v base="$base" '{ n = split($0, p, /[ \t\r=\[\],;"'\''#]+/); for (i = 1; i <= n; i++) if (index(p[i], base) > 0) print p[i] }' "$file" 2>/dev/null || true)
EOF
  return 1
}

any_apt_source_references_keyring() {
  local source_parts="$1" sources_list="$2" keyring="$3" src_file
  for src_file in "${source_parts}"*.list "${source_parts}"*.sources "$sources_list"; do
    [ -e "$src_file" ] || [ -L "$src_file" ] || continue
    [ -f "$src_file" ] || return 0
    file_references_keyring "$src_file" "$keyring" && return 0
  done
  return 1
}

any_rpm_repo_references_keyring() {
  local keyring="$1" repo_file
  for repo_file in /etc/yum.repos.d/*.repo /etc/zypp/repos.d/*.repo; do
    [ -e "$repo_file" ] || [ -L "$repo_file" ] || continue
    [ -f "$repo_file" ] || return 0
    file_references_keyring "$repo_file" "$keyring" && return 0
  done
  return 1
}

cleanup_linux_repo() {
  case "$1" in
    purge)
      local apt_source_parts="/etc/apt/sources.list.d/"
      local apt_sources_list="/etc/apt/sources.list"
      if command -v apt-config >/dev/null 2>&1; then
        local apt_cfg
        apt_cfg="$(apt-config shell apt_source_parts Dir::Etc::sourceparts/d apt_sources_list Dir::Etc::sourcelist/f 2>/dev/null || true)"
        if [ -n "$apt_cfg" ]; then
          eval "$apt_cfg"
        fi
      fi
      apt_source_parts="${apt_source_parts%/}/"
      local keyring="/usr/share/keyrings/orca-ide.gpg"
      if safe_remove_managed_repo_file "${apt_source_parts}orca-ide.sources"; then
        if ! any_apt_source_references_keyring "$apt_source_parts" "$apt_sources_list" "$keyring"; then
          safe_remove_file "$keyring" || true
        fi
      fi
      ;;
    0)
      local removed_managed=0
      if safe_remove_managed_repo_file "/etc/yum.repos.d/orca-ide.repo"; then
        removed_managed=1
      fi
      if safe_remove_managed_repo_file "/etc/zypp/repos.d/orca-ide.repo"; then
        removed_managed=1
      fi
      local keyring="/etc/pki/rpm-gpg/RPM-GPG-KEY-orca-ide"
      if [ "$removed_managed" -eq 1 ] && ! any_rpm_repo_references_keyring "$keyring"; then
        safe_remove_file "$keyring" || true
      fi
      ;;
  esac
}

( cleanup_linux_repo "${1-}" ) || true

exit 0
