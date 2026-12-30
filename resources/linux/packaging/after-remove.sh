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

safe_remove_file() {
  local target="$1"
  local parent
  parent="$(dirname "$target")"
  [ -d "$parent" ] && [ ! -L "$parent" ] || return 0
  if [ -f "$target" ] && [ ! -L "$target" ]; then
    rm -f "$target" || true
  fi
}

cleanup_linux_repo() {
  case "$1" in
    purge)
      local apt_source_parts="/etc/apt/sources.list.d/"
      if command -v apt-config >/dev/null 2>&1; then
        local apt_cfg
        apt_cfg="$(apt-config shell apt_source_parts Dir::Etc::sourceparts/d 2>/dev/null || true)"
        if [ -n "$apt_cfg" ]; then
          eval "$apt_cfg"
        fi
      fi
      apt_source_parts="${apt_source_parts%/}/"
      safe_remove_file "${apt_source_parts}orca-ide.sources"
      safe_remove_file "${apt_source_parts}orca-ide.list"
      safe_remove_file "/usr/share/keyrings/orca-ide.gpg"
      ;;
    0)
      safe_remove_file "/etc/yum.repos.d/orca-ide.repo"
      safe_remove_file "/etc/zypp/repos.d/orca-ide.repo"
      safe_remove_file "/etc/pki/rpm-gpg/RPM-GPG-KEY-orca-ide"
      ;;
  esac
}

( cleanup_linux_repo "${1-}" ) || true

exit 0
