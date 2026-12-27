import { wslShellExitMarkerPrintf } from '../../../shared/shell/wsl/wsl-shell-exit-marker'

/**
 * WSL: `exit` reports its status so the host can tell the shell's own exit from the distro
 * stopping, then exits with that same status. Ctrl-D, a hangup, TERM or a terminate never run it,
 * so those keep the full stop wait and no signal's handling changes. A subshell's `exit`, a trap's
 * (a user's `trap 'exit 1' HUP` or `TRAPHUP() { exit 1 }` is a hangup), or one zsh would refuse (jobs left, or more than one
 * argument), reports nothing.
 */
export const ZSH_WSL_SHELL_EXIT_MARKER_BLOCK = `__orca_wsl_exit() {
  builtin local __orca_status=$?
  if (( $# > 1 )); then
    builtin exit "$@"
    return
  fi
  (( $# )) && __orca_status=$1
  # A trap: \`trap '...' SIG\` shows in zsh_eval_context, a TRAPSIG function only in funcstack.
  if (( ! ZSH_SUBSHELL && ! \${#jobstates} && ! \${zsh_eval_context[(I)trap]} &&
    ! \${funcstack[(I)TRAP[A-Z]*]} )) &&
    [[ $__orca_status == <-> ]]; then
    builtin ${wslShellExitMarkerPrintf('"$__orca_status"')}
  fi
  builtin exit "$__orca_status"
}`

/** Runs inside the deferred init, after user startup files: a user's own `exit` stays theirs. */
export const ZSH_WSL_SHELL_EXIT_MARKER_REGISTRATION = `  if [[ -n "\${WSL_DISTRO_NAME:-}" ]] && (( ! $+functions[exit] && ! $+aliases[exit] )) &&
    builtin zmodload zsh/parameter 2>/dev/null; then
    exit() { __orca_wsl_exit "$@" }
  else
    builtin unfunction __orca_wsl_exit
  fi`
