import { OMP_DRAFT_LAUNCH_PREFIX } from './omp-draft-launch'
import {
  quoteStartupArg,
  tokenizeStartupCommand,
  type AgentStartupShell
} from './tui-agent-startup-shell'
import { startupProgramTokenIndex, withPowerShellCallOperator } from './powershell-call-operator'

export const ORCA_OMP_FRESH_CONFIG_ENV = 'ORCA_OMP_FRESH_CONFIG'
export const OMP_FRESH_CONFIG_FILENAME = 'fresh-session.yml'
export const OMP_FRESH_CONFIG_SOURCE = 'autoResume: false\n'

// Unknown flags may consume values or select a subcommand; leave those commands intact.
// Session selectors, including --session-id, stay unknown so they bail out.
const VALUE_FLAGS = new Set([
  '--model',
  '--provider',
  '--thinking',
  '--config',
  '--profile',
  '--extension',
  '-e',
  '--system-prompt',
  '--append-system-prompt',
  '--tools',
  '--skill',
  '--theme',
  '--api-key',
  '--smol',
  '--slow',
  '--plan',
  '--preset',
  '--goal',
  '--prewalk-into',
  '--plan-yolo-into',
  '--provider-session-id',
  '--prompt-cache-key',
  '--system-prompt-template',
  '--agent-name',
  '--cwd',
  '--mode',
  '--add-dir',
  '--session-dir',
  '--models',
  '--service-tier',
  '--hook',
  '--trusted-extension',
  '--plugin-dir',
  '--skills',
  '--only-mcp',
  '--max-time',
  '--output-schema',
  '--output-schema-mode',
  '--warn-cost',
  '--max-cost',
  '--approval-mode',
  '--spinner-interval',
  '--max-fps',
  '--motion',
  '--prepaint'
])
const SWITCH_FLAGS = new Set([
  '--no-extensions',
  '--no-skills',
  '--no-prompt-templates',
  '--prewalk',
  '--no-prewalk',
  '--plan-yolo',
  '--no-session',
  '--no-tools',
  '--no-judge',
  '--no-spotlight',
  '--offline',
  '--no-lsp',
  '--no-pty',
  '--hide-thinking',
  '--advisor',
  '--wait-async',
  '--external-thinking',
  '--no-rules',
  '--no-context-files',
  '--no-title',
  '--no-ui',
  '--print-thoughts',
  '--auto-approve',
  '--yolo',
  '--allow-home'
])
// `@` keeps an echo-on prompt from printing the substituted body.
const CMD_FRESH_CONFIG_FOR = 'for %! in (.) do @'

function freshConfigPath(shell: AgentStartupShell): string {
  return shell === 'cmd'
    ? `"%~$${ORCA_OMP_FRESH_CONFIG_ENV}:!"`
    : shell === 'powershell'
      ? `"$env:${ORCA_OMP_FRESH_CONFIG_ENV}"`
      : `"$${ORCA_OMP_FRESH_CONFIG_ENV}"`
}

export function withFreshOmpExtension(
  command: string,
  shell: AgentStartupShell,
  path: string
): string {
  const config =
    shell === 'cmd' && (command.startsWith('( if exist ') || command.startsWith('if exist '))
      ? `"%${ORCA_OMP_FRESH_CONFIG_ENV}%"`
      : freshConfigPath(shell)
  const arg = quoteStartupArg(path, shell)
  // Both POSIX definitions are themselves single-quoted arguments to eval.
  const extension = command.startsWith(OMP_DRAFT_LAUNCH_PREFIX)
    ? `'${quoteStartupArg(arg, 'posix')}'`
    : arg
  return command.replaceAll(` --config ${config}`, (match) => `${match} --extension ${extension}`)
}

/** Apply fresh intent to one launch command, never the saved resume configuration. */
export function withFreshOmpLaunch(command: string, shell: AgentStartupShell, suffix = ''): string {
  const parsed = tokenizeStartupCommand(command, shell)
  const head = parsed.ok ? startupProgramTokenIndex(parsed.tokens, shell) : 0
  if (!parsed.ok || parsed.spans.slice(head).some((span) => span.divergesFromShell)) {
    return command + suffix
  }
  const executable = parsed.tokens[head]?.split(/[\\/]/).at(-1)?.toLowerCase()
  if (!['omp', 'omp.exe', 'omp.cmd', 'omp.bat', 'omp.sh', 'omp.js'].includes(executable ?? '')) {
    return command + suffix
  }
  let index = parsed.tokens[head + 1] === 'launch' ? head + 2 : head + 1
  for (; index < parsed.tokens.length; index++) {
    const token = parsed.tokens[index]
    const equals = token.indexOf('=')
    const flag = equals === -1 ? token : token.slice(0, equals)
    if (VALUE_FLAGS.has(flag)) {
      if (equals === -1 && ++index >= parsed.tokens.length) {
        return command + suffix
      }
    } else if (!SWITCH_FLAGS.has(token)) {
      return command + suffix
    }
  }
  const path = freshConfigPath(shell)
  // The PowerShell guard below runs this inside a block, where the planner's line-start `&` cannot reach.
  const launch = `${withPowerShellCallOperator(command, shell)} --config ${path}${suffix}`
  const error =
    'Orca: fresh OMP settings are unavailable on this host. Restart the terminal after updating Orca.'
  if (shell === 'powershell') {
    return `if (${path} -and (Test-Path -LiteralPath ${path} -PathType Leaf)) { ${launch} } else { $global:LASTEXITCODE = 1; Write-Error '${error}' }`
  }
  if (shell === 'cmd') {
    // By-name %~$NAME:! reads paths even inside expanded startup variables, where %NAME% stays literal.
    // The FOR variable substitutes only %!/%~…! across the body; quoted prompt ! is escaped, although raw overrides could form it.
    return `${CMD_FRESH_CONFIG_FOR}if exist ${path} (if not exist "${path.slice(1, -1)}\\*" (${launch}) else (echo ${error} 1>&2 & verify invalid 2>nul)) else (echo ${error} 1>&2 & verify invalid 2>nul)`
  }
  const available = `printenv ${ORCA_OMP_FRESH_CONFIG_ENV} >/dev/null && test -f ${path}`
  // && is supported by bash, zsh, and fish; invoking directly preserves shell aliases/functions.
  return `${available} || printf '%s\\n' '${error}' >&2; ${available} && ${launch}`
}

const POWERSHELL_FRESH_GUARD =
  /^(if \(.*? -PathType Leaf\)\) \{ )(.*) \} else \{ \$global:LASTEXITCODE = 1; /

/** The `omp` call inside the PowerShell guard above. */
export function freshOmpPowerShellCallSlice(
  command: string
): { start: number; end: number } | null {
  const guard = isFreshOmpLaunchCommand(command) ? POWERSHELL_FRESH_GUARD.exec(command) : null
  return guard && { start: guard[1].length, end: guard[1].length + guard[2].length }
}

/** Recognize only the host-settings guards generated by this module. */
export function isFreshOmpLaunchCommand(command: string | undefined): boolean {
  if (command?.startsWith(OMP_DRAFT_LAUNCH_PREFIX)) {
    return true
  }
  const guarded = command?.startsWith('( ') ? command.slice(2) : command
  return Boolean(
    guarded &&
    [
      `printenv ${ORCA_OMP_FRESH_CONFIG_ENV} >/dev/null && test -f "$${ORCA_OMP_FRESH_CONFIG_ENV}"`,
      `if ("$env:${ORCA_OMP_FRESH_CONFIG_ENV}" -and (Test-Path -LiteralPath "$env:${ORCA_OMP_FRESH_CONFIG_ENV}" -PathType Leaf))`,
      `${CMD_FRESH_CONFIG_FOR}if exist "%~$${ORCA_OMP_FRESH_CONFIG_ENV}:!" (if not exist "%~$${ORCA_OMP_FRESH_CONFIG_ENV}:!\\*"`,
      // Lines built before the by-name guard can still be persisted or come from an older host.
      `if exist "%${ORCA_OMP_FRESH_CONFIG_ENV}%" (if not exist "%${ORCA_OMP_FRESH_CONFIG_ENV}%\\*"`
    ].some((prefix) => guarded.startsWith(prefix))
  )
}
