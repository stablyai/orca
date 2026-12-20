#!/usr/bin/env bash
# Replace the installed Quibo.app with the latest GitHub release.
set -euo pipefail

usage="Usage: scripts/quibo-update.sh [--dry-run]"
repo="${QUIBO_REPO:-omarjesusperezortiz/quibo}"
app="${QUIBO_APP:-/Applications/Quibo.app}"
bundle_id=dev.quibo.app
work=""
staging=""

die() {
  echo "Update failed: $*" >&2
  exit 1
}

cleanup() {
  if [[ -n "$staging" && -e "$staging/old.app" && ! -e "$app" ]]; then
    mv "$staging/old.app" "$app" || {
      echo "The previous app is in $staging/old.app" >&2
      staging=""
    }
  fi
  if [[ -n "$staging" ]]; then rm -rf "$staging"; fi
  if [[ -n "$work" ]]; then rm -rf "$work"; fi
}

plist_value() {
  /usr/libexec/PlistBuddy -c "Print :$2" "$1/Contents/Info.plist"
}

build_time() {
  [[ "$1" =~ [-.]local\.([0-9]+)\. ]] && echo "${BASH_REMATCH[1]}"
}

# Only the main process: helpers and the terminal daemon outlive a normal quit.
app_running() {
  pgrep -f "^$app/Contents/MacOS/Quibo( --.*)?\$" >/dev/null
}

main() {
  local dry_run=0 arg
  for arg in "$@"; do
    case "$arg" in
      --dry-run) dry_run=1 ;;
      -h | --help) echo "$usage"; return 0 ;;
      *) echo "$usage" >&2; return 2 ;;
    esac
  done
  [[ "$(uname -s)" == Darwin ]] || die "this script only runs on macOS."
  [[ "$(uname -m)" == arm64 ]] || die "releases are built for Apple silicon only."
  command -v gh >/dev/null || die "install the GitHub CLI (brew install gh), then run gh auth login."

  local tag latest current=none
  tag="$(gh release view -R "$repo" --json tagName -q .tagName)" || die "cannot read the latest release of $repo."
  latest="${tag#v}"
  [[ "$latest" =~ ^[0-9A-Za-z.+-]+$ ]] || die "unexpected release tag."
  if [[ -e "$app" ]]; then
    current="$(plist_value "$app" CFBundleShortVersionString)" || die "cannot read the version of $app."
  fi
  echo "Installed: $current"
  echo "Latest:    $latest"

  if [[ "$current" == "$latest" ]]; then
    echo "Quibo is up to date."
    return 0
  fi
  local current_time latest_time
  current_time="$(build_time "$current")" || current_time=""
  latest_time="$(build_time "$latest")" || latest_time=""
  if [[ -n "$current_time" && -n "$latest_time" ]] && ((current_time > latest_time)); then
    echo "The installed app is newer than the latest release. Nothing to do."
    return 0
  fi
  if ((dry_run)); then
    echo "Dry run: would update $app."
    return 0
  fi

  trap cleanup EXIT
  work="$(mktemp -d)"
  gh release download "$tag" -R "$repo" -D "$work" -p '*-arm64-mac.zip' -p latest-mac.yml ||
    die "download failed."
  local zip="$work/Quibo-$latest-arm64-mac.zip" expected actual
  [[ -f "$zip" && -f "$work/latest-mac.yml" ]] || die "the release has no zip or latest-mac.yml for $latest."
  expected="$(awk -v name="Quibo-$latest-arm64-mac.zip" \
    '$1 == "-" && $2 == "url:" { found = ($3 == name) } found && $1 == "sha512:" { print $2; exit }' \
    "$work/latest-mac.yml")"
  actual="$(openssl dgst -sha512 -binary "$zip" | openssl base64 -A)"
  [[ -n "$expected" && "$expected" == "$actual" ]] || die "checksum mismatch for the downloaded zip."

  mkdir "$work/extracted"
  ditto -x -k "$zip" "$work/extracted" || die "cannot extract the zip."
  local new="$work/extracted/Quibo.app"
  [[ -d "$new" && ! -L "$new" ]] || die "the zip has no Quibo.app."
  [[ "$(plist_value "$new" CFBundleIdentifier)" == "$bundle_id" ]] || die "the zip holds another app."
  [[ "$(plist_value "$new" CFBundleShortVersionString)" == "$latest" ]] || die "the app version is not $latest."
  codesign --verify --deep --strict "$new" || die "the app signature is broken."

  # Staged beside the target so the swap is a rename on one volume.
  staging="$(mktemp -d "$(dirname "$app")/.quibo-update.XXXXXX")" || die "cannot write to $(dirname "$app")."
  ditto "$new" "$staging/Quibo.app"
  xattr -cr "$staging/Quibo.app"

  if app_running; then
    echo "Quitting Quibo."
    osascript -e "tell application id \"$bundle_id\" to quit" || die "cannot quit Quibo; quit it and run this again."
    local waited=0
    while app_running; do
      ((waited < 60)) || die "Quibo is still running; quit it and run this again."
      sleep 1
      waited=$((waited + 1))
    done
  fi

  if [[ -e "$app" ]]; then mv "$app" "$staging/old.app"; fi
  mv "$staging/Quibo.app" "$app" || die "could not move the new app into place; keeping the old one."
  echo "Updated to $latest."
  open "$app" || die "the new app is installed but did not open."
}

main "$@"; exit
