#!/bin/bash

usage() {
  printf '%s\n' \
    'Usage: bash hw-work-workload-gate.sh run <private-root> -- <absolute-command> [args...]' \
    '       bash hw-work-workload-gate.sh drain <private-root> <timeout-seconds>' \
    '       bash hw-work-workload-gate.sh fixture-candidate <private-root> -- <absolute-command> [args...]' >&2
  exit 2
}

fail() {
  printf 'Workload gate: %s\n' "$1" >&2
  exit 1
}

[[ $# -ge 3 && "$2" == /* ]] || usage
action=$1
root=$(/usr/bin/realpath -e -- "$2") || fail 'invalid state directory'
shift 2
[[ -d "$root" && -O "$root" && "$(/usr/bin/stat -c %a -- "$root")" == 700 ]] ||
  fail 'state directory must be owned by the workload supervisor with mode 0700'

case "$action" in
  run | fixture-candidate) [[ $# -ge 2 && "$1" == -- && "$2" == /* ]] || usage ;;
  drain) [[ $# == 1 && "$1" =~ ^[1-9][0-9]{0,3}$ ]] || usage ;;
  *) usage ;;
esac

umask 077
closed="$root/admission-closed"
restart_block="$root/block-starts"
exec 9>>"$root/workloads.lock" || fail 'cannot open the stable workload lock'
case "$action" in
  run)
    [[ ! -e "$closed" && ! -L "$closed" ]] || fail 'admission is closed'
    /usr/bin/flock --shared --nonblock 9 || fail 'cannot acquire a workload lease'
    [[ ! -e "$closed" && ! -L "$closed" ]] || fail 'admission is closed'
    shift
    "$@"
    status=$?
    exit "$status"
    ;;
  drain)
    # Publish closed admission before waiting for jobs that already hold a shared lease.
    if ! /usr/bin/mkdir -- "$closed" 2>/dev/null; then
      [[ -d "$closed" && ! -L "$closed" ]] || fail 'cannot close admission'
    fi
    /usr/bin/sync -- "$closed" "$root" || fail 'could not persist the admission block'
    /usr/bin/flock --exclusive --timeout "$1" 9 ||
      fail 'participating work did not finish; admission remains closed'
    [[ -d "$closed" && ! -L "$closed" ]] || fail 'the admission block was removed during drain'
    printf '%s\n' '{"admissionClosed":true,"participatingJobsDrained":true}'
    ;;
  fixture-candidate)
    [[ -d "$closed" && ! -L "$closed" ]] || fail 'candidate requires closed admission'
    [[ -f "$restart_block" && ! -L "$restart_block" ]] || fail 'candidate requires the restart marker'
    [[ "${LISTEN_PID:-}" == "$$" && "${LISTEN_FDS:-}" == 1 && -S "/proc/$$/fd/3" ]] ||
      fail 'candidate requires one systemd activation socket'
    /usr/bin/flock --exclusive --nonblock 9 || fail 'candidate cannot start while work is enrolled'
    [[ -d "$closed" && ! -L "$closed" && -f "$restart_block" && ! -L "$restart_block" ]] ||
      fail 'a cutover guard was removed before candidate launch'
    shift
    # Exec preserves the PID named by LISTEN_PID and the listener on fd 3.
    exec "$@"
    ;;
esac