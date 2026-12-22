#!/usr/bin/env bash
# Build an unsigned Quibo.app from this checkout; install it, or package a .dmg and .zip.
set -euo pipefail

usage="Usage: scripts/build-local-mac.sh [--package] [--dry-run]"
dry_run=0
package=0
for arg in "$@"; do
  case "$arg" in
    --dry-run) dry_run=1 ;;
    --package) package=1 ;;
    -h | --help) echo "$usage"; exit 0 ;;
    *) echo "$usage" >&2; exit 2 ;;
  esac
done

[[ "$(uname -s)" == Darwin ]] || { echo "This script only runs on macOS." >&2; exit 1; }
cd "$(dirname "${BASH_SOURCE[0]}")/.."

case "$(uname -m)" in
  arm64) arch=arm64 out_dir=dist/mac-arm64 ;;
  x86_64) arch=x64 out_dir=dist/mac ;;
  *) echo "Unsupported architecture: $(uname -m)" >&2; exit 1 ;;
esac

built_app="$out_dir/Quibo.app"
installed_app="$HOME/Applications/Quibo.app"
staging_app="$installed_app.new"

run() {
  printf '+'
  printf ' %q' "$@"
  printf '\n'
  if ((!dry_run)); then "$@"; fi
}

check_not_running() {
  if pgrep -f "$installed_app/Contents/MacOS/" >/dev/null; then
    echo "Quit $installed_app first; replacing a running app breaks it." >&2
    ((dry_run)) || exit 1
  fi
}

# No Apple identity: release modes off, helpers signed ad-hoc ("-").
unset ORCA_MAC_RELEASE ORCA_MAC_HOURLY ORCA_MAC_ADHOC CSC_LINK
export CSC_NAME=- CSC_IDENTITY_AUTO_DISCOVERY=false

((package)) || check_not_running

run pnpm install --frozen-lockfile
run pnpm -C mobile install --frozen-lockfile
run pnpm run build:desktop:assets
run pnpm run build:native
run pnpm run ensure:electron-runtime

if ((!dry_run)); then
  identity="$(node --input-type=module -e '
    import { getLocalBuildIdentity } from "./config/scripts/desktop-distribution/macos/build-mac-local.mjs"
    const { commit, version } = getLocalBuildIdentity()
    console.log(commit, version)')"
  read -r ORCA_BUILD_COMMIT ORCA_LOCAL_BUILD_VERSION <<<"$identity"
  export ORCA_BUILD_COMMIT ORCA_LOCAL_BUILD_VERSION
fi

# A stale bundle must never be installed if packaging produces nothing.
run rm -rf "$built_app"
run pnpm exec electron-builder --config config/electron-builder.config.cjs \
  --mac dir "--$arch" --publish never -c.mac.identity=null
# arm64 refuses to launch a bundle without at least an ad-hoc signature.
# QUIBO_SIGN_IDENTITY (see scripts/quibo/setup-local-signing.sh) keeps one stable signer across
# rebuilds, so macOS Keychain stops asking again for "Quibo Safe Storage" after every build.
sign_identity="${QUIBO_SIGN_IDENTITY:--}"
sign_keychain="${QUIBO_SIGN_KEYCHAIN:-$HOME/Library/Keychains/quibo-signing.keychain-db}"
sign_keychain_pass_file="${QUIBO_SIGN_KEYCHAIN_PASS_FILE:-$HOME/.quibo-signing-keychain-pass}"
codesign_args=(--force --deep)

if [[ -f "$sign_keychain" && -f "$sign_keychain_pass_file" ]]; then
  printf "+ security unlock-keychain %q
" "$sign_keychain"
  if ((!dry_run)); then
    security unlock-keychain -p "$(cat "$sign_keychain_pass_file")" "$sign_keychain"
  fi
  target_name="$sign_identity"
  if [[ "$target_name" == - ]]; then
    target_name="Quibo Local Signing"
  fi
  # Resolve exact SHA-1 from the dedicated keychain so a duplicate cert in login.keychain-db is never ambiguous.
  kc_sha1="$(security find-identity -p codesigning "$sign_keychain" 2>/dev/null | grep -F -- "\"$target_name\"" | awk '{ print $2; exit }' || true)"
  if [[ -n "$kc_sha1" ]]; then
    sign_identity="$kc_sha1"
    codesign_args+=(--keychain "$sign_keychain")
  fi
elif [[ "$sign_identity" == - ]] && security find-identity -p codesigning 2>/dev/null | grep -Fq ""Quibo Local Signing""; then
  sign_identity="Quibo Local Signing"
fi
run codesign "${codesign_args[@]}" --sign "$sign_identity" "$built_app"

if ((package)); then
  run pnpm exec electron-builder --config config/electron-builder.config.cjs \
    --mac dmg zip "--$arch" --prepackaged "$built_app" --publish never -c.mac.identity=null
  ((dry_run)) || echo "Packaged .dmg and .zip in $PWD/dist"
  exit 0
fi

check_not_running
run mkdir -p "$HOME/Applications"
run rm -rf "$staging_app"
run ditto "$built_app" "$staging_app"
# Clears com.apple.quarantine so Gatekeeper does not block the unsigned app.
# For a copy moved from another Mac, run: xattr -cr ~/Applications/Quibo.app
run xattr -cr "$staging_app"
run rm -rf "$installed_app"
run mv "$staging_app" "$installed_app"

if ((dry_run)); then
  echo "Dry run: nothing was built or installed."
else
  echo "Installed $installed_app"
  echo "Next: smoke-test it (scripts/smoke/real-app/README.md)"
fi
