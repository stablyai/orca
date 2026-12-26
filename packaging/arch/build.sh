#!/usr/bin/env bash
# Build orca-ide-<version>-1-{x86_64,aarch64}.pkg.tar.zst from a published release's .deb files.
#
#   packaging/arch/build.sh <version-without-v> <output-dir>
#
# Needs Arch with base-devel, and a regular user because makepkg refuses root. Nothing is compiled,
# so one x86_64 host builds both architectures.
set -euo pipefail

if [[ $# -ne 2 || ! "$1" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "usage: $0 <X.Y.Z> <output-dir>" >&2
  exit 2
fi
version="$1"
mkdir -p "$2"
out="$(cd "$2" && pwd)"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

for pair in x86_64:amd64 aarch64:arm64; do
  arch="${pair%:*}"
  deb="$work/$arch.deb"
  curl --fail --location --silent --show-error --retry 3 -o "$deb" \
    "https://github.com/stablyai/orca/releases/download/v$version/orca-ide_${version}_${pair#*:}.deb"

  mkdir "$work/$arch"
  cp "$here/PKGBUILD" "$work/$arch/"
  # Why a config file: makepkg.conf sets CARCH, so the target architecture must come after it.
  printf '%s\n' 'source /etc/makepkg.conf' "CARCH=$arch" "CHOST=$arch-pc-linux-gnu" \
    "PKGDEST='$out'" "BUILDDIR='$work/$arch'" 'PKGEXT=.pkg.tar.zst' >"$work/$arch.conf"
  # Why env -u: makepkg lets these variables override the config file.
  (cd "$work/$arch" && env -u CARCH -u CHOST -u PKGDEST -u BUILDDIR -u PKGEXT \
    ORCA_VERSION="$version" ORCA_DEB="$deb" ORCA_LICENSE="$here/../../LICENSE" \
    makepkg --config "$work/$arch.conf" --nodeps --force --noconfirm --nosign)

  test -s "$out/orca-ide-$version-1-$arch.pkg.tar.zst"
  rm -rf "$deb" "${work:?}/$arch"
done
