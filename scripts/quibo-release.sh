#!/usr/bin/env bash
# Build Quibo from main and publish it as a GitHub release. Run on the Mac mini.
set -euo pipefail

usage="Usage: scripts/quibo-release.sh [--if-new] [--dry-run] [--install-nightly | --uninstall-nightly]"
repo="${QUIBO_REPO:-omarjesusperezortiz/quibo}"
label=com.quibo.release-nightly
plist="$HOME/Library/LaunchAgents/$label.plist"
log="$HOME/Library/Logs/Quibo/release-nightly.log"

die() {
  echo "Release failed: $*" >&2
  exit 1
}

run() {
  printf '+'
  printf ' %q' "$@"
  printf '\n'
  if ((!dry_run)); then "$@"; fi
}

install_nightly() {
  local script="$PWD/scripts/quibo-release.sh"
  [[ "$script$PATH$HOME" != *[\<\>\&]* ]] || die "paths with < > or & are not supported."
  if ((dry_run)); then
    echo "Dry run: would install $plist (daily at 03:00)."
    return 0
  fi
  mkdir -p "$(dirname "$plist")" "$(dirname "$log")"
  cat >"$plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$label</string>
  <key>ProgramArguments</key>
  <array><string>/bin/bash</string><string>$script</string><string>--if-new</string></array>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>$PATH</string></dict>
  <key>StartCalendarInterval</key><dict><key>Hour</key><integer>3</integer><key>Minute</key><integer>0</integer></dict>
  <key>StandardOutPath</key><string>$log</string>
  <key>StandardErrorPath</key><string>$log</string>
</dict>
</plist>
PLIST
  launchctl bootout "gui/$(id -u)/$label" >/dev/null 2>&1 || true
  launchctl bootstrap "gui/$(id -u)" "$plist"
  echo "Nightly release installed (03:00). Log: $log"
}

uninstall_nightly() {
  if ((dry_run)); then
    echo "Dry run: would remove $plist."
    return 0
  fi
  launchctl bootout "gui/$(id -u)/$label" >/dev/null 2>&1 || true
  rm -f "$plist"
  echo "Nightly release removed."
}

main() {
  dry_run=0
  local if_new=0 action=release arg
  for arg in "$@"; do
    case "$arg" in
      --dry-run) dry_run=1 ;;
      --if-new) if_new=1 ;;
      --install-nightly) action=install ;;
      --uninstall-nightly) action=uninstall ;;
      -h | --help) echo "$usage"; return 0 ;;
      *) echo "$usage" >&2; return 2 ;;
    esac
  done
  [[ "$(uname -s)" == Darwin ]] || die "this script only runs on macOS."
  cd "$(dirname "${BASH_SOURCE[0]}")/.."
  case "$action" in
    install) install_nightly; return 0 ;;
    uninstall) uninstall_nightly; return 0 ;;
  esac
  [[ "$(uname -m)" == arm64 ]] || die "releases are built on Apple silicon only."
  command -v gh >/dev/null || die "install the GitHub CLI (brew install gh), then run gh auth login."

  [[ "$(git branch --show-current)" == main ]] || die "check out main first."
  [[ -z "$(git status --porcelain)" ]] || die "the checkout has local changes."
  run git fetch origin main
  run git merge --ff-only origin/main
  local head
  head="$(git rev-parse HEAD)"
  ((dry_run)) || [[ "$head" == "$(git rev-parse origin/main)" ]] || die "main has commits that are not on origin."

  if ((if_new)); then
    local latest
    latest="$(gh release list -R "$repo" --limit 1 --json tagName -q '.[0].tagName')" ||
      die "cannot list releases of $repo."
    if [[ "$latest" == *".${head:0:12}" ]]; then
      echo "$latest already releases this commit. Nothing to do."
      return 0
    fi
  fi

  run rm -f dist/latest-mac.yml
  run scripts/build-local-mac.sh --package
  if ((dry_run)); then
    echo "Dry run: would publish v<version> to $repo. Nothing was built or published."
    return 0
  fi

  local version
  version="$(awk '$1 == "version:" { print $2; exit }' dist/latest-mac.yml)"
  [[ "$version" == *-local.*".${head:0:12}" ]] || die "dist/latest-mac.yml is not a build of ${head:0:12}."
  local zip="dist/Quibo-$version-arm64-mac.zip"
  local assets=("$zip" "$zip.blockmap" dist/quibo-macos-arm64.dmg dist/quibo-macos-arm64.dmg.blockmap dist/latest-mac.yml)
  local asset
  for asset in "${assets[@]}"; do
    [[ -f "$asset" ]] || die "missing $asset."
  done
  run gh release create "v$version" "${assets[@]}" -R "$repo" --target "$head" \
    --title "Quibo $version" --notes "Unsigned arm64 build of $head." --latest
}

main "$@"; exit
