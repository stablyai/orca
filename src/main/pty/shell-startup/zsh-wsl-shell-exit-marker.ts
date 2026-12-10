import { wslShellExitMarkerPrintf } from '../../../shared/shell/wsl/wsl-shell-exit-marker'

/**
 * WSL: report the shell's own exit (`exit`, Ctrl-D) so the host can tell it from the distro
 * stopping. A terminate either kills zsh outright or (systemd distros) hangs it up; zshexit runs on
 * a hangup too, with a status a shell's own `exit 1` can give, so a hangup marks itself and stays
 * silent. A user's own HUP, TERM or EXIT trap keeps the pane on the full stop wait instead.
 */
export const ZSH_WSL_SHELL_EXIT_MARKER_BLOCK = `__orca_wsl_shell_exit_marker() {
  builtin local __orca_status=$?
  [[ -n "\${__orca_wsl_signaled:-}" ]] || builtin ${wslShellExitMarkerPrintf('"$__orca_status"')}
}
# Lists the shell's traps without a subshell (zsh clears them in one); unprovable counts as trapped.
__orca_wsl_shell_has_user_traps() {
  builtin zmodload -F zsh/files b:zf_rm 2>/dev/null || return 0
  builtin local __orca_file="\${TMPDIR:-/tmp}/.orca-zsh-traps.$$.$RANDOM"
  { builtin trap >| "$__orca_file" } 2>/dev/null || return 0
  builtin local __orca_traps="$(<"$__orca_file")"
  zf_rm -f -- "$__orca_file"
  [[ "$__orca_traps" == *(HUP|TERM|EXIT)* ]] || (( $+functions[TRAPHUP] + $+functions[TRAPTERM] + $+functions[TRAPEXIT] ))
}`

/** Runs inside the deferred init, after user startup files. */
export const ZSH_WSL_SHELL_EXIT_MARKER_REGISTRATION = `  if [[ -n "\${WSL_DISTRO_NAME:-}" ]] && ! __orca_wsl_shell_has_user_traps; then
    builtin typeset -ga zshexit_functions
    (( \${zshexit_functions[(Ie)__orca_wsl_shell_exit_marker]} )) ||
      zshexit_functions+=(__orca_wsl_shell_exit_marker)
    # Outlive this function's local traps; a hangup marks itself, then dies of it as before.
    builtin unsetopt local_traps
    TRAPHUP() {
      builtin typeset -g __orca_wsl_signaled=1
      builtin unfunction TRAPHUP
      builtin kill -HUP $$
    }
  fi
  builtin unfunction __orca_wsl_shell_has_user_traps`
