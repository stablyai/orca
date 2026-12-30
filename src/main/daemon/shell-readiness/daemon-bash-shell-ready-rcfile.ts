import {
  BASH_SHELL_LIFECYCLE_INIT,
  BASH_SHELL_LIFECYCLE_EMITTER
} from '../../bash-shell-lifecycle-integration'
import { BASH_CWD_REPORT_BLOCK } from '../../pty/shell-startup/shell-cwd-report'
import { getPosixOmpShellWrapper } from '../../pty/shell-startup/omp-shell-wrapper'
import { ORCA_CLI_POSIX_PATH_RESTORE } from '../../../shared/shell/launch/orca-cli-shell-path'
import { MANAGED_DATA_ACCOUNT_POSIX_RESTORE } from '../../../shared/shell/launch/agents/managed-data-account-shell'
import { getPosixCodexShellLaunchPreflight } from '../../../shared/shell/launch/agents/codex-shell-function'
import { getPosixClaudeShellFunction } from '../../../shared/shell/launch/agents/claude-shell-function'
import { BASH_PROMPT_COMMAND_COMPOSITION_BLOCK } from '../../pty/shell-startup/bash-prompt-command-composition'
import {
  BASH_STARTUP_EXEC_GUARD_DISARM_BLOCK,
  getBashStartupExecGuardArmBlock
} from '../../pty/shell-startup/bash-startup-exec-guard'
import {
  BASH_FEATURE_CHANNEL_BLOCK,
  SHELL_STARTUP_IDENTITY_MARKER_BLOCK
} from '../../pty/shell-startup/shell-templates'

export function getDaemonBashShellReadyRcfileContent(): string {
  return `# Orca daemon bash shell-ready wrapper
${BASH_FEATURE_CHANNEL_BLOCK}
${SHELL_STARTUP_IDENTITY_MARKER_BLOCK}
${BASH_SHELL_LIFECYCLE_INIT}
# Consume the feature channel before profiles so child processes cannot inherit the selection.
__orca_ready_marker=""
__orca_want_markers=""
__orca_has_feature ready && __orca_ready_marker=1
__orca_has_feature markers && __orca_want_markers=1
__orca_public_markers="$__orca_want_markers$__orca_ready_marker"
unset _orca_shell_features
unset -f __orca_has_feature
${getBashStartupExecGuardArmBlock({ zshFeatures: 'overlay${__orca_want_markers:+,markers}' })}
# A system bashrc may already run ble.sh; it never exports this state, so exported copies are inherited.
for __orca_ble_var in _ble_attached _ble_decode_bind_state; do
  [[ -n "\${!__orca_ble_var+set}" ]] || continue
  case "$(declare -p "$__orca_ble_var" 2>/dev/null)" in "declare -x"*) unset "$__orca_ble_var" ;; esac
done
unset __orca_ble_var
[[ -f /etc/profile ]] && source /etc/profile
if [[ -f "$HOME/.bash_profile" ]]; then
  source "$HOME/.bash_profile"
elif [[ -f "$HOME/.bash_login" ]]; then
  source "$HOME/.bash_login"
elif [[ -f "$HOME/.profile" ]]; then
  source "$HOME/.profile"
fi
${BASH_STARTUP_EXEC_GUARD_DISARM_BLOCK}
# Force bracketed paste on older readline so multiline startup prompts remain one literal paste.
[[ $- == *i* ]] && bind 'set enable-bracketed-paste on' 2>/dev/null
__orca_restore_agent_teams_path() {
  [[ -n "\${ORCA_AGENT_TEAMS_SHIM_DIR:-}" ]] || return 0
  case "$PATH" in
    "\${ORCA_AGENT_TEAMS_SHIM_DIR}"|"\${ORCA_AGENT_TEAMS_SHIM_DIR}:"*) return 0 ;;
  esac
  export PATH="\${ORCA_AGENT_TEAMS_SHIM_DIR}:$PATH"
}
__orca_restore_agent_teams_path
${ORCA_CLI_POSIX_PATH_RESTORE}
# Restore the managed OpenCode config after user profiles may have replaced it.
[[ -n "\${ORCA_OPENCODE_CONFIG_DIR:-}" ]] && export OPENCODE_CONFIG_DIR="\${ORCA_OPENCODE_CONFIG_DIR}"
${MANAGED_DATA_ACCOUNT_POSIX_RESTORE}
[[ -n "\${ORCA_MIMOCODE_CONFIG_DIR:-}" ]] && export MIMOCODE_CONFIG_DIR="\${ORCA_MIMOCODE_CONFIG_DIR}"
${getPosixOmpShellWrapper()}
# Preserve the managed CODEX_HOME after user profiles.
[[ -n "\${ORCA_CODEX_HOME:-}" ]] && export CODEX_HOME="\${ORCA_CODEX_HOME}"
${getPosixCodexShellLaunchPreflight() + getPosixClaudeShellFunction()}
__orca_prompt_declaration="$(declare -p PROMPT_COMMAND 2>/dev/null)" || :
case "\${__orca_prompt_declaration%% PROMPT_COMMAND=*}" in
  "declare -"*r*) __orca_lifecycle_enabled="" ;;
esac
unset __orca_prompt_declaration
if [[ -n "$__orca_public_markers" || -n "$__orca_lifecycle_enabled" ]]; then
${BASH_CWD_REPORT_BLOCK}
# OSC 133 C/D clears stale agent status when a CLI exits without a stop hook.
__orca_initializing_wrapper=1
${BASH_SHELL_LIFECYCLE_EMITTER}
__orca_osc133_precmd() {
  local exit_code=$?
  __orca_in_prompt_command=1
  if [[ -n "\${__orca_restore_ready_ps1:-}" ]]; then
    PS1="\${PS1%'\\[\\e]777;orca-shell-ready\\a\\]'}"
    unset __orca_restore_ready_ps1
  fi
  [[ -z "$__orca_public_markers" ]] || __orca_osc133_cwd_report
  __orca_osc133_command_end "$exit_code"
  [[ -z "\${__orca_ble_lifecycle:-}" ]] || __orca_osc133_observe prompt
  [[ -z "$__orca_public_markers" ]] || printf "\\033]133;A\\007"
  return "$exit_code"
}
__orca_osc133_command_end() {
  if [[ -n "\${__orca_in_command:-}" ]]; then
    [[ -z "$__orca_public_markers" ]] || printf "\\033]133;D;%s\\007" "$1"
    unset __orca_in_command
  fi
}
__orca_osc133_preexec() {
  local __orca_preexec_status=$?
  if [[ -n "\${__orca_prompt_status_capture_command:-}" && "$BASH_COMMAND" == "$__orca_prompt_status_capture_command" ]]; then
    unset __orca_initial_prompt
    __orca_in_legacy_prompt_wrapper=1
    return 0
  fi
  if [[ -n "\${__orca_initializing_wrapper:-}\${__orca_in_debug_capture:-}\${__orca_initial_prompt:-}\${__orca_in_prompt_dispatch:-}\${__orca_in_legacy_prompt_wrapper:-}\${__orca_in_prompt_command:-}" ]]; then
    [[ -z "\${__orca_initializing_wrapper:-}\${__orca_in_debug_capture:-}" ]] || return 0
    if [[ -n "\${__orca_initial_prompt:-}" && "$BASH_COMMAND" == "__orca_osc133_precmd" ]]; then
      unset __orca_initial_prompt; return 0
    fi
    if [[ -n "\${__orca_in_prompt_dispatch:-}" ]]; then
      [[ -n "\${__orca_dispatching_user_prompt_command:-}" ]] || return 0
      if [[ "\${FUNCNAME[1]:-}" == "__orca_run_prompt_command_array" ]]; then
        case "$BASH_COMMAND" in
          '(( __orca_exit_code == 0 ))'|'__orca_restore_prompt_status "$__orca_exit_code"'|'eval "$__orca_prompt_part"'|'eval "$__orca_final_prompt_command"'|__orca_dispatching_user_prompt_command=*|__orca_osc133_precmd|__orca_osc133_epilogue) return 0 ;;
        esac
      fi
    elif [[ "\${FUNCNAME[1]:-}" == "__orca_run_prompt_command_array" || "$BASH_COMMAND" == "__orca_run_prompt_command_array" ]]; then
      return 0
    fi
    [[ -z "\${__orca_in_legacy_prompt_wrapper:-}" || -n "\${__orca_dispatching_user_prompt_command:-}" ]] || return 0
    if [[ -n "\${__orca_in_prompt_command:-}" && "$BASH_COMMAND" == "__orca_in_debug_capture=1" ]]; then
      return 0
    fi
  fi
  case "\${FUNCNAME[1]:-}" in
    __orca_osc133_*|__orca_restore_prompt_status|__bp_*) return 0 ;;
  esac
  case "$BASH_COMMAND" in
    __orca_osc133_precmd|__orca_osc133_epilogue) return 0 ;;
    # The prefix is only special while bash-preexec prompt hooks run.
    __bp_*) [[ -n "\${__orca_in_prompt_command:-}" ]] && return 0 ;;
  esac
  [[ -n "\${__orca_in_command:-}" ]] || __orca_osc133_observe running
  __orca_run_user_debug_trap "$__orca_preexec_status" || {
    local __orca_debug_result=$?
    if shopt -q extdebug; then return "$__orca_debug_result"; fi
  }
  # Chain the framework trap captured before each prompt's lifecycle re-arm.
  if [[ -n "\${__orca_chained_debug_trap:-}" ]]; then
    eval "$__orca_chained_debug_trap" || true
  fi
  [[ -z "\${__orca_in_prompt_command:-}" ]] || return 0
  # Emit C once per foreground command, excluding prompt hooks and repeated chained-trap calls.
  [[ -z "\${__orca_in_command:-}" ]] || return 0
  # functrace subshells (e.g. PS0 $(...)) inherit this trap but cannot set __orca_in_command here.
  (( BASH_SUBSHELL == 0 )) || return 0
  __orca_osc133_command_start
}
__orca_osc133_command_start() {
  [[ -z "\${__orca_ble_lifecycle:-}" ]] || __orca_osc133_observe running
  [[ -z "$__orca_public_markers" ]] || printf "\\033]133;C\\007"
  __orca_in_command=1
}
# Adopt the latest user trap before reclaiming lifecycle ownership.
__orca_osc133_epilogue() {
  # functrace runs DEBUG inside the adoption helpers; keep the prompt flag set so they cannot emit C.
  __orca_adopt_outer_debug_trap
  __orca_osc133_observe prompt
  unset __orca_in_prompt_command
  trap '__orca_osc133_preexec "$_"' DEBUG
  __orca_osc133_ready
}
__orca_osc133_ready() {
  # Readline renders PS1 after entering raw mode; prompt hooks still run in cooked mode.
  if [[ -n "$__orca_ready_marker" ]]; then
    # Attached ble.sh (0.3+) discards Bash's own prompt output and owns the TTY, so print directly.
    if [[ -n "\${_ble_attached-}" ]]; then
      # Its first render runs this before the key decoder attaches; wait for a later prompt.
      if [[ "\${_ble_decode_bind_state:-none}" != none ]]; then
        printf "\\033]777;orca-shell-ready\\007"
        __orca_ready_marker=""
      fi
    else
      PS1="\${PS1-}"'\\[\\e]777;orca-shell-ready\\a\\]'
      __orca_restore_ready_ps1=1
      __orca_ready_marker=""
    fi
  fi
}
unset __orca_want_markers
# Manual ble-attach saved PROMPT_COMMAND and drew the first prompt before this wrapper ran.
# Finish at POSTEXEC, before ble.sh re-enables prompt input modes that would trigger recovery.
if [[ -n "\${_ble_attached-}" ]] && declare -F blehook >/dev/null &&
  blehook PREEXEC+=__orca_osc133_command_start POSTEXEC+='__orca_osc133_command_end "$?"' PRECMD+=__orca_osc133_precmd; then
  __orca_ble_lifecycle=1
  __orca_osc133_precmd
  __orca_osc133_ready
else
${BASH_PROMPT_COMMAND_COMPOSITION_BLOCK}
__orca_prepend_prompt_command "__orca_osc133_precmd"
__orca_append_prompt_command '__orca_in_debug_capture=1; __orca_prompt_had_functrace=""; if [[ -o functrace ]]; then __orca_prompt_had_functrace=1; set +T; fi; __orca_outer_debug_trap_spec="$(trap -p DEBUG)"; [[ -z "$__orca_prompt_had_functrace" ]] || set -T; unset __orca_prompt_had_functrace __orca_in_debug_capture'
__orca_append_prompt_command "__orca_osc133_epilogue"
__orca_had_functrace=""
[[ -o functrace ]] && __orca_had_functrace=1
set +T
__orca_debug_trap_spec="$(trap -p DEBUG)"
[[ -z "$__orca_had_functrace" ]] || set -T
if [[ -n "$__orca_debug_trap_spec" && "$__orca_debug_trap_spec" != "trap -- '__orca_osc133_preexec"* ]]; then
  __orca_debug_trap_command="\${__orca_debug_trap_spec#trap -- }"
  __orca_debug_trap_command="\${__orca_debug_trap_command% DEBUG}"
  eval "__orca_user_debug_trap=$__orca_debug_trap_command"
fi
unset __orca_debug_trap_spec __orca_debug_trap_command __orca_had_functrace
unset -f __orca_normalize_prompt_command_part __orca_normalize_prompt_command __orca_prepend_prompt_command __orca_append_prompt_command
unset __orca_prompt_command_normalized
# Arm DEBUG after setup so rcfile commands cannot emit a fake lifecycle before the first prompt.
__orca_initial_prompt=1
trap '__orca_osc133_preexec "$_"' DEBUG
fi
unset __orca_initializing_wrapper
else
unset __orca_want_markers
fi
`
}
