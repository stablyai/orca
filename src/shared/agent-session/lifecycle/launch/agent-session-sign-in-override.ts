import {
  quoteStartupArg,
  type AgentStartupShell
} from '../../../agent-launch/startup/tui-agent-startup-shell'
import { structuredAgentCommandPlan } from '../../../agent-launch/startup/tui-agent-launch-command-override'

/** An override naming only the stock program needs no wrapper and preserves Orca's shell shims (e.g. Windows npm fallback). */
export function isStockSignInProgramOnly(
  head: readonly string[] | null,
  stockProgram: string,
  shell: AgentStartupShell | null | undefined
): boolean {
  if (!head || head.length !== 1) {
    return false
  }
  const posix = shell !== 'cmd' && shell !== 'powershell'
  return posix ? head[0] === stockProgram : head[0].toLowerCase() === stockProgram.toLowerCase()
}

/** The Command's program and leading args, or null for the stock CLI when this shell can't type them as chat runs them. */
export function resolveSignInOverrideHead(options: {
  shell?: AgentStartupShell | null
  commandOverride?: string
  platform?: NodeJS.Platform
}): string[] | null {
  const { shell } = options
  const platform =
    options.platform ?? (shell === undefined || shell === 'posix' ? undefined : 'win32')
  const plan = options.commandOverride?.trim()
    ? structuredAgentCommandPlan(options.commandOverride, platform)
    : null
  const head = plan ? [plan.program, ...plan.prefixArgs] : null
  const posix = shell !== 'cmd' && shell !== 'powershell'
  // Why: shells expand only a POSIX `~/` as chat does; Windows PowerShell drops native args' quotes and empties,
  // and stops parsing at `--%` even quoted.
  const typeable = head?.every(
    (word) =>
      (!word.startsWith('~') || (posix && word.startsWith('~/'))) &&
      (shell !== 'powershell' || (word !== '' && !word.includes('"') && word !== '--%'))
  )
  // An unknown Windows shell can't be guarded; `env` reads leading `-` as an option and `=` as an assignment.
  const program = head?.[0] ?? ''
  const runnable = shell !== null && !program.startsWith('-') && !(posix && program.includes('='))
  return typeable && runnable ? head : null
}

const SAFE_SHELL_WORD = /^[A-Za-z0-9_./:\\-]+$/

/** A bare word reads alike in POSIX, PowerShell and cmd, so the stock line stays as users would type it. */
export function isSafeSignInWord(
  word: string,
  shell: AgentStartupShell | null | undefined
): boolean {
  if (!SAFE_SHELL_WORD.test(word)) {
    return false
  }
  // PowerShell keeps a bare `--` and splits bare `-x.y` args in 5.1.
  const powerShellSafe = word !== '--' && !(word.startsWith('-') && word.includes('.'))
  if ((shell ?? 'posix') === 'posix') {
    // An unknown Windows shell (null) may be PowerShell.
    return !word.includes('\\') && (shell !== null || powerShellSafe)
  }
  // cmd reads `/` as a switch.
  return shell === 'powershell' ? powerShellSafe : !word.includes('/')
}

function quoteSignInWord(word: string, shell: AgentStartupShell): string {
  if (isSafeSignInWord(word, shell)) {
    return word
  }
  // Why: a quoted `~` is literal, so keep it bare for the shell to expand to home.
  return shell === 'posix' && word.startsWith('~/')
    ? `~/${quoteStartupArg(word.slice(2), shell)}`
    : quoteStartupArg(word, shell)
}

/** `override` when argv starts with the user's program: bypass shell builtins, keywords, aliases and functions
 *  so the terminal runs the same external executable chat resolves directly. Use `'exec'` after `sh`'s `exec`,
 *  which searches PATH for an executable and cannot invoke the `command` builtin on Linux. */
export function renderSignInArgv(
  argv: readonly string[],
  shell: AgentStartupShell | null | undefined,
  override?: 'line' | 'exec'
): string | null {
  if (shell === null) {
    return argv.every((word) => isSafeSignInWord(word, shell)) ? argv.join(' ') : null
  }
  if (shell === 'powershell' && override) {
    const program = quoteStartupArg(argv[0], shell)
    const rest = argv.slice(1).map((word) => quoteSignInWord(word, shell))
    // Prefer Application (.exe/.cmd) over ExternalScript (.ps1) so npm shims run under Restricted execution policy.
    const invoke = /[\\/]/.test(argv[0])
      ? `& ${program}`
      : `& ($(if ($c = Get-Command ${program} -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1) { $c } else { Get-Command ${program} -CommandType ExternalScript -ErrorAction Stop | Select-Object -First 1 })).Source`
    return rest.length > 0 ? `${invoke} ${rest.join(' ')}` : invoke
  }
  if (shell === 'cmd' && override) {
    // Why quote argv[0]: a quoted program in cmd.exe never matches internal builtins (even `path\...`).
    const program = quoteStartupArg(argv[0], shell)
    const rest = argv.slice(1).map((word) => quoteSignInWord(word, shell))
    return rest.length > 0 ? `${program} ${rest.join(' ')}` : program
  }
  const line = argv.map((word) => quoteSignInWord(word, shell ?? 'posix')).join(' ')
  if (!override || shell === 'cmd') {
    return line
  }
  return override === 'exec' ? `env ${line}` : `command env ${line}`
}
