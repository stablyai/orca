import { FISH_CWD_REPORT_BLOCK } from '../../../shared/shell/fish-cwd-report'
import { ORCA_CLI_FISH_PATH_RESTORE } from '../../../shared/shell/launch/orca-cli-shell-path'
import { SHELL_STARTUP_FEATURE_ENV } from './shell-startup-features'
import { POSIX_SHELL_STARTUP_COMMAND_ENV } from './posix-shell-startup-command'

export const ZSH_WRAPPER_DIR_MARKER_FILE = '.orca-shell-wrapper'

export const ZSH_WRAPPER_DIR_MARKER_CONTENT = `# Orca-generated zsh startup wrapper directory.
# Its presence is how Orca recognises its own wrapper dir instead of treating it
# as the user's ZDOTDIR. Do not edit; the whole directory is regenerated.
`

// Consume feature env before user config so children cannot inherit the selection.
export const ZSH_FEATURE_CHANNEL_BLOCK = `builtin typeset -ga _orca_shell_features
_orca_shell_features=(\${(s:,:)\${${SHELL_STARTUP_FEATURE_ENV}:-}})
builtin unset ${SHELL_STARTUP_FEATURE_ENV}
# Consume now: user config can drop the deferred hook, leaving exported history state to leak into children.
builtin typeset -g _orca_histfile="\${ORCA_HISTFILE:-}"
builtin unset ORCA_HISTFILE
__orca_has_feature() { (( \${_orca_shell_features[(Ie)$1]} )) }`

export const BASH_FEATURE_CHANNEL_BLOCK = `_orca_shell_features=",\${${SHELL_STARTUP_FEATURE_ENV}:-},"
builtin unset ${SHELL_STARTUP_FEATURE_ENV}
__orca_has_feature() { [[ "$_orca_shell_features" == *",$1,"* ]]; }`

// Point ZDOTDIR at the sibling zsh wrapper while bash login files run, so an `exec zsh` in one keeps Orca's
// integration. Armed only for files that exec zsh: exec'd fish or tmux would keep these variables for good.
// A file that sets ZDOTDIR itself is left alone: ours would defeat a ${ZDOTDIR:-default}.
export function getBashLoginProfileZshHandoffOpenBlock(features: string): string {
  return `__orca_zsh_handoff_dir="\${BASH_SOURCE[0]%/bash/rcfile}/zsh"
__orca_login_text=""
for __orca_login_file in "$HOME/.bash_profile" "$HOME/.bash_login" "$HOME/.profile" "$HOME/.bashrc"; do
  [[ -f "$__orca_login_file" ]] && { __orca_login_text+="$(<"$__orca_login_file")"$'\\n'; } 2>/dev/null
done
__orca_exec_shell_line=$'exec[[:space:]][^\\n]*(zsh|SHELL)'
if [[ "$__orca_login_text" == *zsh* && "$__orca_login_text" != *ZDOTDIR* && "$__orca_login_text" =~ $__orca_exec_shell_line && -f "$__orca_zsh_handoff_dir/.zshenv" ]]; then
  export ORCA_ORIG_ZDOTDIR="\${ZDOTDIR:-}" ZDOTDIR="$__orca_zsh_handoff_dir"
  export ${SHELL_STARTUP_FEATURE_ENV}="${features}\${${POSIX_SHELL_STARTUP_COMMAND_ENV}:+,startup}\${__orca_ready_marker:+,ready}"
else
  __orca_zsh_handoff_dir=""
fi
unset __orca_login_file __orca_login_text __orca_exec_shell_line`
}

export const BASH_LOGIN_PROFILE_ZSH_HANDOFF_CLOSE_BLOCK = `if [[ -n "$__orca_zsh_handoff_dir" ]]; then
  if [[ "\${ZDOTDIR:-}" == "$__orca_zsh_handoff_dir" ]]; then
    export ZDOTDIR="\${ORCA_ORIG_ZDOTDIR:-}"
    [[ -n "$ZDOTDIR" ]] || unset ZDOTDIR
  fi
  unset ORCA_ORIG_ZDOTDIR ${SHELL_STARTUP_FEATURE_ENV}
fi
unset __orca_zsh_handoff_dir`

export const SHELL_STARTUP_IDENTITY_MARKER_BLOCK = `__orca_has_feature identity && printf "\\033]777;orca-shell-start:%s\\007" "$$"`

// Restore and consume ZDOTDIR before user startup files; reject stale Orca wrapper paths.
export const ZSH_ZDOTDIR_HANDBACK_BLOCK = `__orca_usable_zdotdir() {
  [[ -n "\${1:-}" ]] || return 1
  [[ "$1" != */shell-ready/zsh ]] || return 1
  [[ ! -f "$1/${ZSH_WRAPPER_DIR_MARKER_FILE}" ]] || return 1
  [[ -d "$1" ]]
}
if __orca_usable_zdotdir "\${ORCA_ORIG_ZDOTDIR:-}"; then
  builtin export ZDOTDIR="$ORCA_ORIG_ZDOTDIR"
else
  builtin unset ZDOTDIR
fi
builtin unset ORCA_ORIG_ZDOTDIR ORCA_ZSHENV_SOURCE_DIR
builtin unfunction __orca_usable_zdotdir`

// Parse registration before user code can switch emulation; source at top level to preserve scope.
export const ZSH_USER_ZSHENV_SOURCE_BLOCK = `{
  builtin typeset _orca_user_zshenv="\${ZDOTDIR-$HOME}/.zshenv"
  [[ ! -r "$_orca_user_zshenv" ]] || builtin source -- "$_orca_user_zshenv"
} always {
  builtin unset _orca_user_zshenv
  if (( ! $+_orca_deferred_init_done )); then
    builtin typeset -ag precmd_functions
    (( \${precmd_functions[(Ie)__orca_deferred_init]} )) || precmd_functions+=(__orca_deferred_init)
    __orca_arm_deferred_line_init
  fi
}`

// zle-line-init runs after line editing starts; emit before user hooks can fail and suppress readiness.
export function getZshShellReadyMarkerRegistrationBlock(
  escapedMarker: string,
  supportsStartupCommand = false
): string {
  // Emit the shell-ready marker once on the first prompt so subsequent redraws stay clean.
  const markerBlock = `  if [[ "\${__orca_emit_ready_marker-1}" == 1 ]]; then
    builtin typeset -g __orca_emit_ready_marker=0
    printf "${escapedMarker}"
  fi`
  const startupCommandBlock = supportsStartupCommand
    ? `
  if (( \${+${POSIX_SHELL_STARTUP_COMMAND_ENV}} )); then
    BUFFER="\$${POSIX_SHELL_STARTUP_COMMAND_ENV}"
    CURSOR=\${#BUFFER}
    builtin unset ${POSIX_SHELL_STARTUP_COMMAND_ENV}
    zle accept-line
  fi`
    : ''
  return `# Preserve the original user widget across re-sourcing; builtin/completion widgets cannot chain as plain functions.
if [[ "\${widgets[zle-line-init]:-}" == "user:__orca_prompt_mark" ]]; then
  :
elif (( \${+widgets[zle-line-init]} )) && [[ "\${widgets[zle-line-init]}" == user:* ]]; then
  __orca_prev_line_init_fn="\${widgets[zle-line-init]#user:}"
else
  __orca_prev_line_init_fn=""
fi
__orca_prompt_mark() {
${markerBlock}
  # Call as a function so $WIDGET remains zle-line-init for add-zle-hook-widget dispatchers.
  if [[ -n "\${__orca_prev_line_init_fn:-}" ]]; then
    "\${__orca_prev_line_init_fn}" "$@"
  fi${startupCommandBlock}
}
zle -N zle-line-init __orca_prompt_mark`.replace(/\n\n}\n$/, '\n}\n')
}

// fish_prompt runs after config but before bracketed-paste mode; PostReadyFlushGate covers that gap.
export function getFishShellReadyInitCommand(
  escapedMarker: string,
  emitReadyMarker = true,
  supportsStartupCommand = false
): string {
  const readyMarkerBlock = emitReadyMarker ? `  builtin printf "${escapedMarker}"\n` : ''
  const startupCommandBlock = supportsStartupCommand
    ? `  if set -q ${POSIX_SHELL_STARTUP_COMMAND_ENV}
    set -l __orca_command "\$${POSIX_SHELL_STARTUP_COMMAND_ENV}"
    set -e ${POSIX_SHELL_STARTUP_COMMAND_ENV}
    builtin printf '%s\\n' "$__orca_command"
    eval "$__orca_command"
    return $status
  end\n`
    : ''
  const pathRestoreBlock = ORCA_CLI_FISH_PATH_RESTORE.split('\n')
    .map((line) => (line ? `  ${line}` : line))
    .join('\n')
  return `${FISH_CWD_REPORT_BLOCK}
function __orca_shell_ready_marker --on-event fish_prompt
  functions -e __orca_shell_ready_marker
${pathRestoreBlock}
${readyMarkerBlock}${startupCommandBlock}end`
}
