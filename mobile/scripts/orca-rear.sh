#!/usr/bin/env bash
# Usage: ANDROID_SERIAL=... ./scripts/orca-rear.sh [Orca-Rear.apk]
set -euo pipefail
adb_bin="${ADB:-adb}"
pkg=dev.orca.app.rear
board="$pkg/.RearActivity"
phone() { "$adb_bin" "$@"; }

if [[ -z "${ANDROID_SERIAL:-}" ]]; then
  # Manual wireless connections and Bonjour can list the same phone several times.
  devices=$(phone devices | awk -F '\t' '$2 == "device" && $1 !~ /^emulator-/ { print $1 }')
  if [[ -z "$devices" ]]; then
    echo 'Connect a phone, or set ANDROID_SERIAL to an authorized adb device.' >&2
    exit 1
  fi
  if [[ "$devices" == *$'\n'* ]]; then
    first=''
    while IFS= read -r transport; do
      hardware=$(phone -s "$transport" shell getprop ro.serialno | tr -d '\r')
      if [[ -z "$hardware" || "$hardware" == unknown || ( -n "$first" && "$hardware" != "$first" ) ]]; then
        echo 'Multiple devices. Set ANDROID_SERIAL to select a phone.' >&2
        exit 1
      fi
      first=$hardware
    done <<< "$devices"
  fi
  export ANDROID_SERIAL="${devices%%$'\n'*}"
fi

displays=$(phone shell cmd display get-displays | tr -d '\r')
target=$(printf '%s\n' "$displays" | sed -nE '/FLAG_TRUSTED.*real (976 x 596|596 x 976),/s/^Display id ([1-9][0-9]*):.*/\1/p')
if ! [[ "$target" =~ ^[1-9][0-9]*$ ]]; then
  echo 'Expected one trusted 976 × 596 secondary display. Wake the rear screen and retry.' >&2
  exit 1
fi
if [[ $# == 1 ]]; then
  phone install -r "$1"
fi
phone shell pm path "$pkg" | grep -q '^package:' || { echo 'Install Orca Rear first.' >&2; exit 1; }

# Only a standalone, visible root task belonging to this activity may move.
board_task() {
  phone shell am stack list | tr -d '\r' | awk -v pkg="$pkg" '
    /^RootTask id=/ {
      root=substr($2,4); display=""
      for(i=3;i<=NF;i++) if($i ~ /^displayId=/) display=substr($i,11)
    }
    $1 == "taskId="root":" && ($2 == pkg"/.RearActivity" || $2 == pkg"/"pkg".RearActivity") && /visible=true/ {
      print root,display
    }'
}

# ActivityManager can report a visible task while its surface is missing from the display.
rendered() {
  [[ "$(board_task)" =~ ^[0-9]+\ $target$ ]] || return 1
  phone shell "dumpsys SurfaceFlinger | grep -F 'Output Layer ' | grep -F '$pkg/$pkg.RearActivity#'" >/dev/null
}

model=$(phone shell getprop ro.product.device | tr -d '\r')
if [[ "$model" == popsicle || "$model" == pandora ]]; then
  phone shell input -d "$target" keyevent KEYCODE_WAKEUP
fi
task=$(board_task)
if ! [[ "$task" =~ ^[0-9]+\ $target$ ]]; then
  if [[ -z "$task" ]]; then
    # HyperOS 3 on the 17 Pro Max rejects direct launches with result 102.
    if [[ "$model" == popsicle ]]; then
      phone shell am start -W --display 0 -n "$board"
    else
      phone shell am start -W --display "$target" -n "$board" || true
    fi
    task=$(board_task)
  fi
  if [[ -z "$task" ]]; then
    phone shell am start -W --display 0 -n "$board"
    task=$(board_task)
  fi
  if [[ "$task" =~ ^([0-9]+)\ 0$ ]]; then
    # Moving during the launch transition produces an all-black layer on HyperOS.
    id="${BASH_REMATCH[1]}"
    sleep 1.2
    [[ "$(board_task)" == "$id 0" ]] || { echo 'Board no longer in foreground.' >&2; exit 1; }
    phone shell am display move-stack "$id" "$target"
  fi
fi
for retry in {1..14}; do
  if rendered; then
    sleep 0.7
    if rendered; then
      echo "Orca Board rendered on display $target"
      exit 0
    fi
  fi
  sleep 0.25
done
echo 'No stable Orca Board surface. Wake the rear screen, unlock the phone and retry.' >&2
exit 1
