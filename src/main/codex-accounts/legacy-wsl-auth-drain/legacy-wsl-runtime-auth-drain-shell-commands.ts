import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { WSL_CODEX_SESSION_BRIDGE_SCRIPT } from '../../codex/history/bridges/wsl-codex-session-bridge-script'

export const RETIRED_SESSION_BRIDGE_COMMAND = `bash -c ${quotePosixShell(WSL_CODEX_SESSION_BRIDGE_SCRIPT)} bash "$legacy_home/sessions" "$target_home/sessions" "$session_link_manifest" "$session_stage_root"`
export const RETIRED_RECENT_SESSION_BRIDGE_COMMAND = `${RETIRED_SESSION_BRIDGE_COMMAND} recent "$session_scan_start" "$session_scan_day"`
const ROLLBACK_SESSION_LINKS_COMMAND = `bash -c ${quotePosixShell(`while IFS= read -r -d '' staged_file && IFS= read -r -d '' target_file; do
  if [ -e "$target_file" ] || [ -L "$target_file" ]; then
    [ -f "$staged_file" ] && [ ! -L "$staged_file" ] && [ "$target_file" -ef "$staged_file" ] || exit 1
    rm -- "$target_file" || exit 1
  fi
  if [ -e "$staged_file" ] || [ -L "$staged_file" ]; then
    [ -f "$staged_file" ] && [ ! -L "$staged_file" ] || exit 1
    rm -- "$staged_file" || exit 1
  fi
done < "$1"`)} bash`

const COMMIT_SESSION_LINKS_COMMAND = `bash -c ${quotePosixShell(`while IFS= read -r -d '' staged_file && IFS= read -r -d '' target_file; do
  if [ -e "$staged_file" ] || [ -L "$staged_file" ]; then
    [ -f "$staged_file" ] && [ ! -L "$staged_file" ] || exit 1
    rm -- "$staged_file" || exit 1
  fi
done < "$1"`)} bash`

// `mv -n`, here and for the source: `[ ! -e ]` is also true when the stat failed.
export const RECOVER_DESTINATION_AUTH_COMMAND = `bash -c ${quotePosixShell(`IFS= read -r -d '' target_auth < "$1" || exit 1
case "$target_auth" in /*) ;; *) exit 1 ;; esac
if [ ! -e "$target_auth" ] && [ ! -L "$target_auth" ]; then
  mv -n -- "$2" "$target_auth" && [ ! -e "$2" ] || exit 1
  chmod 600 "$target_auth" || exit 1
  rm -- "$1" || exit 1
elif [ -f "$target_auth" ] && [ ! -L "$target_auth" ] && [ "$target_auth" -ef "$2" ]; then
  chmod 600 "$target_auth" || exit 1
  rm -- "$2" "$1" || exit 1
else
  chmod 600 "$2" || exit 1
fi`)} bash "$destination_recovery_path" "$destination_recovery_auth"`

export const DISCARD_DESTINATION_RECOVERY_COMMAND = `bash -c ${quotePosixShell(`IFS= read -r -d '' recorded_target < "$1" || exit 1
[ "$recorded_target" = "$3" ] || exit 1
chmod 600 "$2" "$3" || exit 1
rm -- "$2" "$1" || exit 1`)} bash "$destination_recovery_path" "$destination_recovery_auth" "$target_auth"`

export const ROLLBACK_SESSION_LINKS_FUNCTION = `
rollback_session_links() {
  if [ -e "$session_commit_marker" ] || [ -L "$session_commit_marker" ]; then
    [ -f "$session_commit_marker" ] && [ ! -L "$session_commit_marker" ] || return 1
    commit_session_links || return 1
    return 0
  fi
  if [ -f "$session_link_manifest" ] && [ ! -L "$session_link_manifest" ]; then
    ${ROLLBACK_SESSION_LINKS_COMMAND} "$session_link_manifest" || return 1
    rm -- "$session_link_manifest" || return 1
  elif [ -e "$session_link_manifest" ] || [ -L "$session_link_manifest" ]; then
    return 1
  fi
  rm -rf -- "$session_stage_root" || return 1
}

commit_session_links() {
  if [ ! -e "$session_commit_marker" ] && [ ! -L "$session_commit_marker" ]; then
    : > "$session_commit_marker" || return 1
  fi
  [ -f "$session_commit_marker" ] && [ ! -L "$session_commit_marker" ] || return 1
  if [ -f "$session_link_manifest" ] && [ ! -L "$session_link_manifest" ]; then
    ${COMMIT_SESSION_LINKS_COMMAND} "$session_link_manifest" || return 1
    rm -- "$session_link_manifest" || return 1
  elif [ -e "$session_link_manifest" ] || [ -L "$session_link_manifest" ]; then
    return 1
  fi
  rm -rf -- "$session_stage_root" || return 1
  rm -- "$session_commit_marker" || return 1
}
`

/**
 * Removes what a killed apply left under its process id: SIGKILL and `wsl --terminate` skip its trap.
 * Another process may have that id by now, so one whose command was read and doesn't name the marker
 * is no apply. One that can't be read counts as one.
 */
export const REMOVE_DEAD_APPLY_LEFTOVERS_SCRIPT = `
drain_marker_name="\${3##*/}"
apply_is_running() {
  [ "$1" != "$$" ] || return 1
  kill -0 "$1" 2>/dev/null || [ -e "/proc/$1" ] || return 1
  [ -r "/proc/$1/cmdline" ] || return 0
  apply_command=$(tr '\\0' '\\n' < "/proc/$1/cmdline") || return 0
  case "$apply_command" in *"$drain_marker_name"*) return 0 ;; esac
  return 1
}
for leftover in "$legacy_home"/auth.json.orca-drain-source-* "$3".orca-drain-*; do
  leftover_pid="\${leftover##*[!0-9]}"
  [ -n "$leftover_pid" ] || continue
  [ -f "$leftover" ] || [ -L "$leftover" ] || continue
  apply_is_running "$leftover_pid" || rm -f -- "$leftover" || :
done
`

export const RESOLVE_LEGACY_HOME_SCRIPT = `
legacy_home="$1"
legacy_home_resolved=0
if [ -e "$1" ] || [ -L "$1" ]; then
  legacy_home=$(readlink -f -- "$1") || exit 30
  legacy_home_resolved=1
fi
if [ -e "$2" ] || [ -L "$2" ]; then
  active_home=$(readlink -f -- "$2") || exit 31
  if [ "$legacy_home_resolved" = 1 ]; then
    [ "$active_home" = "$legacy_home" ] || exit 32
  else
    legacy_home="$active_home"
    legacy_home_resolved=1
  fi
fi
`
