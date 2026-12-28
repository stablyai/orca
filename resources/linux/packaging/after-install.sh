#!/bin/bash
# deb/rpm must register orca-ide for headless hosts where the in-app installer cannot run.
# The shim resolves the app relative to itself, so a symlink works; discover the install directory
# because electron-builder sanitizes productName.
set -e

link="/usr/bin/orca-ide"

is_owned_link() {
  [ -L "$link" ] || return 1
  local link_target candidate candidate_target
  link_target="$(readlink -f -- "$link" 2>/dev/null || true)"
  for candidate in /opt/Orca/resources/bin/orca-ide /opt/orca-ide/resources/bin/orca-ide /opt/orca/resources/bin/orca-ide; do
    candidate_target="$(readlink -f -- "$candidate" 2>/dev/null || true)"
    if [ -n "$candidate_target" ] && [ "$link_target" = "$candidate_target" ]; then
      return 0
    fi
  done
  return 1
}

for dir in /opt/Orca /opt/orca-ide /opt/orca; do
  # Never harden through a symlinked install root: chmod would dereference it and
  # strip permissions on whatever the link points at, outside the package tree.
  if [ -d "$dir" ] && [ ! -L "$dir" ]; then
    # Strip group/world write bits on upgrades: dpkg keeps the mode of every directory that already
    # exists, so a writable resources/ would still let any local user swap the app's code.
    chmod go-w "$dir" || true
    if command -v find >/dev/null 2>&1; then
      # Per-path -exec (never batched): find chmods each matched directory before reading its
      # entries, so a local user with write access cannot swap a child for a symlink between
      # find's lstat and the chmod — every ancestor is already hardened by then. -type d/f
      # keeps pre-planted symlinks out of the match set.
      find "$dir" -xdev \( -type d -o -type f \) \( -perm -020 -o -perm -002 \) -exec chmod go-w {} \; || true
    fi

    sandbox="$dir/chrome-sandbox"
    # Never follow a planted symlink: chmod 4755 through one would set setuid-root elsewhere.
    if [ -f "$sandbox" ] && [ ! -L "$sandbox" ]; then
      # Why: packaged Linux installs must leave Chromium's sandbox helper usable
      # on hosts where unprivileged user namespaces are unavailable.
      chmod 4755 "$sandbox" || true
    fi

    shim="$dir/resources/bin/orca-ide"
    if [ -d "$dir/resources" ] && [ ! -L "$dir/resources" ] &&
      [ -d "$dir/resources/bin" ] && [ ! -L "$dir/resources/bin" ] &&
      [ -f "$shim" ] && [ ! -L "$shim" ] && [ -x "$shim" ]; then
      # Only manage our own symlink; never clobber an unrelated /usr/bin/orca-ide.
      if { [ ! -e "$link" ] && [ ! -L "$link" ]; } || is_owned_link; then
        ln -sfn -- "$shim" "$link"
      fi
      break
    fi
  elif [ -L "$dir" ]; then
    echo "orca-ide: $dir is a symlink; skipping sandbox and CLI setup" >&2
  fi
done

exit 0
