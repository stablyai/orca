#!/bin/bash
# Remove only our install-owned symlink; preserve any unrelated /usr/bin/kairo.
set -e

# RPM passes an instance count; dpkg passes the package lifecycle action.
case "${1-}" in
  0 | remove | purge) ;;
  *) exit 0 ;;
esac

link="/usr/bin/kairo"

if [ -L "$link" ]; then
  target="$(readlink "$link" || true)"
  target_dir="$(dirname -- "$target" 2>/dev/null || true)"
  target_base="$(basename -- "$target" 2>/dev/null || true)"
  if [ "$target_base" = "kairo" ]; then
    case "$target_dir" in
      /opt/Kairo/resources/bin|/opt/kairo/resources/bin)
        rm -f "$link"
        ;;
    esac
  fi
fi

exit 0
