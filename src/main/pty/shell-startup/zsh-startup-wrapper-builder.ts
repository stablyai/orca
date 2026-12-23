import { ORCA_CLI_POSIX_PATH_RESTORE } from '../../../shared/shell/launch/orca-cli-shell-path'
import { MANAGED_DATA_ACCOUNT_POSIX_RESTORE } from '../../../shared/shell/launch/agents/managed-data-account-shell'
/** Restore ZDOTDIR before user startup; define functions first so .zshenv emulation cannot change their parsing. */
import { getPosixOmpShellWrapper } from './omp-shell-wrapper'
import { WSL_MANAGED_CLI_PATH_RESTORE } from '../../wsl/execution/wsl-managed-cli-path-restore'
import { getPosixCodexShellLaunchPreflight } from '../../../shared/shell/launch/agents/codex-shell-function'
import { getPosixClaudeShellFunction } from '../../../shared/shell/launch/agents/claude-shell-function'
import {
  ZSH_DEFERRED_LINE_INIT_BLOCK,
  ZSH_DEFERRED_LINE_INIT_CLEANUP_BLOCK,
  ZSH_DEFERRED_LINE_INIT_RETIRE_BLOCK
} from './zsh-deferred-startup-line-init'
import {
  getZshShellReadyMarkerRegistrationBlock,
  SHELL_STARTUP_IDENTITY_MARKER_BLOCK,
  ZSH_FEATURE_CHANNEL_BLOCK,
  ZSH_USER_ZSHENV_SOURCE_BLOCK,
  ZSH_ZDOTDIR_HANDBACK_BLOCK
} from './shell-templates'
import { ZSH_CWD_REPORT_BLOCK } from './shell-cwd-report'
import {
  ZSH_WSL_SHELL_EXIT_MARKER_BLOCK,
  ZSH_WSL_SHELL_EXIT_MARKER_REGISTRATION
} from './zsh-wsl-shell-exit-marker'

export type ZshWrapperRestoreSpec = {
  /** Local-only PATH restore; inert outside WSL. */
  managedWslCli: boolean
  agentTeamsPath: boolean
  /** Relay-only CLI PATH restore. */
  remoteCliBinDir: boolean
  codexHome: boolean
}

export type ZshStartupHookSpec = {
  /** First generated line; omit the # prefix. */
  headerLabel: string
  readyMarkerEscaped: string
  /** OSC 133 command-lifecycle hooks (behind the `markers` feature). */
  osc133CommandMarkers: boolean
  /** Local-only command delivery from the first zle line editor. */
  startupCommandDelivery: boolean
  overlayRestoreComment: string
  restores: ZshWrapperRestoreSpec
}

const AGENT_TEAMS_PATH_RESTORE_BLOCK = `__orca_restore_agent_teams_path() {
  [[ -n "\${ORCA_AGENT_TEAMS_SHIM_DIR:-}" ]] || return 0
  case "$PATH" in
    "\${ORCA_AGENT_TEAMS_SHIM_DIR}"|"\${ORCA_AGENT_TEAMS_SHIM_DIR}:"*) return 0 ;;
  esac
  export PATH="\${ORCA_AGENT_TEAMS_SHIM_DIR}:$PATH"
}
__orca_restore_agent_teams_path`

const OPENCODE_CONFIG_DIR_RESTORE = `[[ -n "\${ORCA_OPENCODE_CONFIG_DIR:-}" ]] && export OPENCODE_CONFIG_DIR="\${ORCA_OPENCODE_CONFIG_DIR}"`
const MIMOCODE_CONFIG_DIR_RESTORE = `[[ -n "\${ORCA_MIMOCODE_CONFIG_DIR:-}" ]] && export MIMOCODE_CONFIG_DIR="\${ORCA_MIMOCODE_CONFIG_DIR}"`
const REMOTE_CLI_BIN_DIR_RESTORE = `[[ -n "\${ORCA_REMOTE_CLI_BIN_DIR:-}" ]] && case ":$PATH:" in *:"\${ORCA_REMOTE_CLI_BIN_DIR}":*) ;; *) export PATH="\${ORCA_REMOTE_CLI_BIN_DIR}:$PATH" ;; esac`
const CODEX_HOME_RESTORE = `# Restore the runtime CODEX_HOME after user rc files.
[[ -n "\${ORCA_CODEX_HOME:-}" ]] && ! __orca_has_feature user-codex-home && export CODEX_HOME="\${ORCA_CODEX_HOME}"`

const ZSH_OSC133_FUNCTION_BLOCK = `__orca_osc133_precmd() {
  local exit_code=$?
  __orca_cwd_report
  if [[ -n "\${__orca_in_command:-}" ]]; then
    builtin printf "\\033]133;D;%s\\007" "$exit_code"
    builtin unset __orca_in_command
  fi
  builtin printf "\\033]133;A\\007"
}
__orca_osc133_preexec() {
  builtin printf "\\033]133;C\\007"
  # Declare explicitly to avoid warn_create_global output above every command.
  builtin typeset -g __orca_in_command=1
}`

// macOS zshrc binds only terminfo's ESC O Home/End; xterm sends ESC [ until application cursor mode, which stock zsh never enables.
// A keymap without CSI bindings (no right arrow) keeps Esc instant; binding one would bring back the KEYTIMEOUT wait.
const ZSH_MACOS_HOME_END_BLOCK = `  if [[ "$OSTYPE" == darwin* ]]; then
    local __orca_home_end="$(builtin bindkey -M main '^[[H'; builtin bindkey -M main '^[[F'; builtin bindkey -M main '^[[C')"
    [[ "$__orca_home_end" == *'[C" undefined-key'* ]] && __orca_home_end=
    [[ "$__orca_home_end" == *'[H" undefined-key'* ]] && builtin bindkey -M main '^[[H' beginning-of-line
    [[ "$__orca_home_end" == *'[F" undefined-key'* ]] && builtin bindkey -M main '^[[F' end-of-line
  fi`

// Why: `cd app && npm run dev` changes directory with no prompt until it exits, so splits opened the old folder.
const ZSH_CHPWD_CWD_REPORT_BLOCK = `__orca_osc7_chpwd() {
  [[ -o interactive && -t 1 && $ZSH_SUBSHELL == 0 ]] || return 0
  __orca_cwd_report
  return 0
}`

function joinBlocks(blocks: (string | null)[]): string {
  return blocks.filter((block): block is string => block !== null).join('\n')
}

function indentBlock(block: string, indent: string): string {
  return block
    .split('\n')
    .map((line) => (line.length > 0 ? `${indent}${line}` : line))
    .join('\n')
}

function featureGuard(name: string, body: (string | null)[]): string | null {
  const blocks = body.filter((block): block is string => block !== null)
  if (blocks.length === 0) {
    return null
  }
  return `  if __orca_has_feature ${name}; then\n${indentBlock(joinBlocks(blocks).replace(/\n$/, ''), '    ')}\n  fi`
}

/** Assigning a variable the user made readonly aborts the whole hook, before the ready mark.
 * `|| :` keeps a failed step from firing the user's ZERR trap. */
function onItsOwn(block: string | null): string | null {
  return block && `{\n${indentBlock(block, '  ')}\n} always { TRY_BLOCK_ERROR=0 } || :`
}

function getOverlayRestoreBlocks(spec: ZshStartupHookSpec): (string | null)[] {
  const restores = [
    spec.restores.agentTeamsPath ? AGENT_TEAMS_PATH_RESTORE_BLOCK : null,
    OPENCODE_CONFIG_DIR_RESTORE,
    MANAGED_DATA_ACCOUNT_POSIX_RESTORE,
    MIMOCODE_CONFIG_DIR_RESTORE,
    spec.restores.remoteCliBinDir ? REMOTE_CLI_BIN_DIR_RESTORE : null,
    getPosixOmpShellWrapper(),
    spec.restores.codexHome ? CODEX_HOME_RESTORE : null
  ]
  return [spec.overlayRestoreComment, ...restores.map(onItsOwn)]
}

function buildDeferredInit(spec: ZshStartupHookSpec): string {
  // Keep the existing hook position for OSC 133; otherwise remove the one-shot hook without leaving a name behind.
  const permanentPrecmd = spec.osc133CommandMarkers
    ? `  if __orca_has_feature markers; then
    precmd_functions=(\${precmd_functions:/__orca_deferred_init/__orca_osc133_precmd})
    (( \${precmd_functions[(Ie)__orca_osc133_precmd]} )) || precmd_functions+=(__orca_osc133_precmd)
    preexec_functions=(__orca_osc133_preexec \${preexec_functions[@]})
  else
    precmd_functions=(\${precmd_functions:#__orca_deferred_init})
  fi`
    : `  precmd_functions=(\${precmd_functions:#__orca_deferred_init})`
  const lineInitRegistration = spec.startupCommandDelivery
    ? `  if __orca_has_feature ready || __orca_has_feature startup; then
    __orca_emit_ready_marker=""
    __orca_has_feature ready && __orca_emit_ready_marker=1
${indentBlock(getZshShellReadyMarkerRegistrationBlock(spec.readyMarkerEscaped, true), '    ')}
  fi`
    : featureGuard('ready', [
        indentBlock(getZshShellReadyMarkerRegistrationBlock(spec.readyMarkerEscaped), '')
      ])

  return `__orca_deferred_init() {
  # Reset user options: NO_UNSET can abort hooks and KSH_ARRAYS breaks the feature lookup.
  builtin emulate -L zsh
  # Startup files can invoke prompt hooks or nested editors before initialization ends.
  [[ ":$ZSH_EVAL_CONTEXT:" == *:file:* ]] && return 0
  (( $+_orca_deferred_init_done )) && return 0
  builtin typeset -g _orca_deferred_init_done=1
  builtin typeset -g precmd_functions
${ZSH_DEFERRED_LINE_INIT_RETIRE_BLOCK}
${permanentPrecmd}
  if ! __orca_has_feature markers; then
    precmd_functions=(__orca_cwd_report \${precmd_functions:#__orca_cwd_report})
    __orca_cwd_report
  fi
${onItsOwn(`  builtin typeset -ga chpwd_functions
  (( \${chpwd_functions[(Ie)__orca_osc7_chpwd]} )) || chpwd_functions+=(__orca_osc7_chpwd)`)}
${joinBlocks([
  spec.restores.managedWslCli ? indentBlock(WSL_MANAGED_CLI_PATH_RESTORE, '  ') : null,
  indentBlock(ORCA_CLI_POSIX_PATH_RESTORE, '  ').replace(/\n$/, ''),
  featureGuard('overlay', getOverlayRestoreBlocks(spec)),
  // A system-default Codex home has no overlay key, but still needs the launch preflight.
  indentBlock(getPosixCodexShellLaunchPreflight() + getPosixClaudeShellFunction(), '  ').replace(
    /\n$/,
    ''
  ),
  onItsOwn(`  if [[ -n "\${_orca_histfile:-}" && "\${HISTFILE:-}" != "$_orca_histfile" ]]; then
    # Before this hook, zsh loaded the file that the startup files named (macOS /etc/zshrc).
    # fc -p assigns both sizes: an unset one would become 0, and restoring a readonly HISTSIZE would abort this hook.
    if (( $+HISTSIZE && $+SAVEHIST )) && [[ -o share_history && -r "$_orca_histfile" && "\${(t)HISTSIZE}" != *readonly* ]]; then
      # Only fc -p records where share_history's next import starts, or it would list this file again.
      local _orca_startup_histfile="\${HISTFILE:-}" _orca_histsize="$HISTSIZE"
      HISTFILE=""
      builtin fc -p "$_orca_histfile" 1 "$SAVEHIST"
      # A list holds at least one entry: fc -p leaves this file's last, older than the rest and evicted below.
      local _orca_first_event="\${(k)history}"
      HISTSIZE="$_orca_histsize"
      [[ ! -r "$_orca_startup_histfile" ]] || builtin fc -R "$_orca_startup_histfile"
      builtin fc -R
      if (( \${+history[\${_orca_first_event:-0}]} )); then
        HISTSIZE=$(( \${#history} - 1 ))
        HISTSIZE="$_orca_histsize"
      fi
    else
      HISTFILE="$_orca_histfile"
      [[ ! -r "$HISTFILE" ]] || builtin fc -R
    fi
  fi`),
  ZSH_MACOS_HOME_END_BLOCK,
  lineInitRegistration,
  ZSH_WSL_SHELL_EXIT_MARKER_REGISTRATION
])}
${
  spec.osc133CommandMarkers
    ? `  # The permanent hook was added during this sweep; run it now so the first prompt gets its mark.
  __orca_has_feature markers && __orca_osc133_precmd\n`
    : ''
}  builtin unset _orca_shell_features _orca_histfile
${ZSH_DEFERRED_LINE_INIT_CLEANUP_BLOCK}
  builtin unfunction __orca_deferred_init __orca_has_feature __orca_arm_deferred_line_init
}`
}

export function buildZshStartupHook(spec: ZshStartupHookSpec): string {
  return `${joinBlocks([
    `# ${spec.headerLabel}`,
    ZSH_ZDOTDIR_HANDBACK_BLOCK,
    ZSH_FEATURE_CHANNEL_BLOCK,
    SHELL_STARTUP_IDENTITY_MARKER_BLOCK,
    spec.osc133CommandMarkers ? ZSH_OSC133_FUNCTION_BLOCK : null,
    ZSH_CWD_REPORT_BLOCK,
    ZSH_CHPWD_CWD_REPORT_BLOCK,
    ZSH_WSL_SHELL_EXIT_MARKER_BLOCK,
    ZSH_DEFERRED_LINE_INIT_BLOCK,
    buildDeferredInit(spec),
    ZSH_USER_ZSHENV_SOURCE_BLOCK
  ])}\n`
}
