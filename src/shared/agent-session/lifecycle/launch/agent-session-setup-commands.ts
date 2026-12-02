import { TUI_AGENT_DISPLAY_NAMES } from '../../../agent-launch/catalog/tui-agent-display-names'
import type { AgentSessionAccountKind } from '../../failures/agent-session-availability'
import {
  quoteStartupArg,
  type AgentStartupShell
} from '../../../agent-launch/startup/tui-agent-startup-shell'
import { structuredAgentCommandPlan } from '../../../agent-launch/startup/tui-agent-launch-command-override'

/** How a chat host installs and signs in each agent. `installCommand` is a POSIX shell line; `windowsInstallScript` is the official PowerShell installer. */
export const AGENT_SESSION_SETUP_COMMANDS = [
  {
    agent: 'claude',
    loginCommand: ['claude', 'auth', 'login'],
    installCommand: 'curl -fsSL https://claude.ai/install.sh | bash',
    windowsInstallScript: 'https://claude.ai/install.ps1'
  },
  // Why device auth from another device: these browser logins redirect to the host's localhost.
  {
    agent: 'codex',
    loginCommand: ['codex', 'login'],
    remoteLoginCommand: ['codex', 'login', '--device-auth'],
    installCommand: 'curl -fsSL https://chatgpt.com/codex/install.sh | sh',
    windowsInstallScript: 'https://chatgpt.com/codex/install.ps1'
  },
  {
    agent: 'grok',
    loginCommand: ['grok', 'login'],
    remoteLoginCommand: ['grok', 'login', '--device-auth']
  },
  {
    agent: 'opencode',
    loginCommand: ['opencode', 'auth', 'login'],
    installCommand: 'curl -fsSL https://opencode.ai/install | bash'
  },
  { agent: 'opencode2', loginCommand: ['opencode2', 'auth', 'login'] },
  { agent: 'pi', loginCommand: ['pi'], slashCommand: '/login' },
  { agent: 'omp', loginCommand: ['omp'], slashCommand: '/login' },
  {
    agent: 'copilot',
    loginCommand: ['copilot', 'login'],
    remoteLoginCommand: ['copilot', 'login', '--device-code'],
    installCommand: 'curl -fsSL https://gh.io/copilot-install | bash'
  },
  // `kimi login` is already a device-code login.
  {
    agent: 'kimi',
    loginCommand: ['kimi', 'login'],
    installCommand: 'curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash'
  },
  {
    agent: 'cursor',
    loginCommand: ['cursor-agent', 'login'],
    installCommand: 'curl https://cursor.com/install -fsS | bash'
  },
  // `hermes model` picks a provider and signs in to it; Hermes has no separate login.
  {
    agent: 'hermes',
    loginCommand: ['hermes', 'model'],
    installCommand: 'curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash'
  },
  {
    agent: 'kiro',
    loginCommand: ['kiro-cli', 'login'],
    remoteLoginCommand: ['kiro-cli', 'login', '--use-device-flow'],
    installCommand: 'curl -fsSL https://cli.kiro.dev/install | bash'
  },
  // `goose configure` picks a provider and model and stores their keys; Goose has no separate login.
  {
    agent: 'goose',
    loginCommand: ['goose', 'configure'],
    installCommand:
      'curl -fsSL https://github.com/aaif-goose/goose/releases/download/stable/download_cli.sh | bash',
    windowsInstallScript: 'https://raw.githubusercontent.com/aaif-goose/goose/main/download_cli.ps1'
  },
  // `--json` takes the pasted sign-in response instead of the browser's localhost callback.
  {
    agent: 'aug',
    loginCommand: ['auggie', 'auth', 'login', '--headless'],
    remoteLoginCommand: ['auggie', 'auth', 'login', '--headless', '--json'],
    installCommand: 'npm install -g @augmentcode/auggie'
  },
  {
    agent: 'kilo',
    loginCommand: ['kilo', 'auth', 'login'],
    installCommand: 'curl -fsSL https://kilo.ai/cli/install | bash'
  },
  {
    agent: 'mimo-code',
    loginCommand: ['mimo', 'auth', 'login'],
    installCommand: 'curl -fsSL https://mimo.xiaomi.com/install | bash',
    windowsInstallScript: 'https://mimo.xiaomi.com/install.ps1'
  },
  {
    agent: 'droid',
    loginCommand: ['droid'],
    slashCommand: '/login',
    installCommand: 'curl -fsSL https://app.factory.ai/cli | sh'
  },
  // Qwen has no login command; `/auth` in its CLI connects a provider.
  {
    agent: 'qwen-code',
    loginCommand: ['qwen'],
    slashCommand: '/auth',
    installCommand:
      'curl -fsSL https://qwen-code-assets.oss-cn-hangzhou.aliyuncs.com/installation/install-qwen-standalone.sh | bash',
    windowsInstallScript:
      'https://qwen-code-assets.oss-cn-hangzhou.aliyuncs.com/installation/install-qwen-standalone.ps1'
  },
  // `cline auth` signs in to Cline or connects another provider.
  { agent: 'cline', loginCommand: ['cline', 'auth'], installCommand: 'npm install -g cline' },
  {
    agent: 'devin',
    loginCommand: ['devin', 'auth', 'login'],
    remoteLoginCommand: ['devin', 'auth', 'login', '--force-manual-token-flow'],
    installCommand: 'curl -fsSL https://cli.devin.ai/install.sh | bash',
    windowsInstallScript: 'https://cli.devin.ai/install.ps1'
  },
  {
    agent: 'codebuddy',
    loginCommand: ['codebuddy'],
    slashCommand: '/login',
    installCommand: 'npm install -g @tencent-ai/codebuddy-code'
  },
  // An `agy` login signs in only chats on agy's own home (`system`); Orca's homes keep their own.
  {
    agent: 'antigravity',
    loginCommand: [],
    systemLoginCommand: ['agy'],
    loginEnv: { AGY_CLI_DISABLE_AUTO_UPDATE: 'true' },
    installCommand: 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
    windowsInstallScript: 'https://antigravity.google/cli/install.ps1'
  }
] as const

export function agentSessionSetupFor(agent: string | undefined) {
  return AGENT_SESSION_SETUP_COMMANDS.find(
    (entry) => entry.agent === agent || TUI_AGENT_DISPLAY_NAMES[entry.agent] === agent
  )
}

/** The terminal command that signs `agent` in on its chat host; `remote` when the user watches from another device.
 *  `commandOverride` is the agent's Command setting, parsed as chat parses it on `platform`; `shell: null` is an unknown Windows shell. */
export function agentSessionSignInCommand(
  agent: string | undefined,
  options: {
    account?: AgentSessionAccountKind
    remote: boolean
    shell?: AgentStartupShell | null
    commandOverride?: string
    platform?: NodeJS.Platform
  }
): string | null {
  const entry = agentSessionSetupFor(agent)
  // Why: host terminals follow the selected managed Claude account; other managed logins aren't known to land.
  if (!entry || (options.account === 'managed' && entry.agent !== 'claude')) {
    return null
  }
  const head = signInOverrideHead(options)
  if (entry.agent === 'claude' && options.account === 'system') {
    return options.shell === null ? null : claudeSystemSignInCommand(options.shell ?? 'posix', head)
  }
  const argv =
    options.account === 'system' && 'systemLoginCommand' in entry
      ? entry.systemLoginCommand
      : options.remote && 'remoteLoginCommand' in entry
        ? entry.remoteLoginCommand
        : entry.loginCommand
  if (argv.length === 0) {
    return null
  }
  return head
    ? renderSignInArgv([...head, ...argv.slice(1)], options.shell, 'line')
    : renderSignInArgv(argv, options.shell)
}

// cmd runs its own command for these names before looking for a program.
const CMD_BUILTINS = new Set(
  'assoc break call cd chdir cls color copy date del dir echo endlocal erase exit for ftype goto if md mkdir mklink move path pause popd prompt pushd rd rem ren rename rmdir set setlocal shift start time title type ver verify vol'.split(
    ' '
  )
)

/** The Command's program and leading args, or null for the stock CLI when this shell can't type them as chat runs them. */
function signInOverrideHead(options: {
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
  // An unknown Windows shell can't be guarded; `command` would read a leading `-` as its own option.
  const program = head?.[0] ?? ''
  const runnable =
    shell !== null &&
    !program.startsWith('-') &&
    !(
      shell === 'cmd' &&
      !/[\\/:]/.test(program) &&
      CMD_BUILTINS.has(program.split('.')[0].toLowerCase())
    )
  return typeable && runnable ? head : null
}

const SAFE_SHELL_WORD = /^[A-Za-z0-9_./:\\-]+$/

/** A bare word reads alike in POSIX, PowerShell and cmd, so the stock line stays as users would type it. */
function isSafeSignInWord(word: string, shell: AgentStartupShell | null | undefined): boolean {
  if (!SAFE_SHELL_WORD.test(word)) {
    return false
  }
  if ((shell ?? 'posix') === 'posix') {
    return !word.includes('\\')
  }
  // cmd reads `/` as a switch; PowerShell keeps a bare `--` for itself.
  return (shell === 'powershell' || !word.includes('/')) && (shell === 'cmd' || word !== '--')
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

/** `override` when argv starts with the user's program: run it past shell syntax and functions, as chat runs it
 *  directly; `exec` when the line follows sh's `exec`, which already does. */
function renderSignInArgv(
  argv: readonly string[],
  shell: AgentStartupShell | null | undefined,
  override?: 'line' | 'exec'
): string | null {
  if (shell === null) {
    return argv.every((word) => isSafeSignInWord(word, shell)) ? argv.join(' ') : null
  }
  const line = argv
    .map((word, index) =>
      index === 0 && override && shell === 'powershell'
        ? quoteStartupArg(word, shell)
        : quoteSignInWord(word, shell ?? 'posix')
    )
    .join(' ')
  // PowerShell runs a quoted program only through the call operator.
  if (shell === 'powershell') {
    return line.startsWith("'") ? `& ${line}` : line
  }
  return override === 'line' && shell !== 'cmd' ? `command ${line}` : line
}

/** What the sign-in terminal adds to its environment, e.g. so a self-updating CLI doesn't update. */
export function agentSessionSignInEnv(
  agent: string | undefined
): Record<string, string> | undefined {
  const entry = agentSessionSetupFor(agent)
  return entry && 'loginEnv' in entry ? { ...entry.loginEnv } : undefined
}

/** Bypass the selected-profile function and restore the config Orca replaced for this login. */
function claudeSystemSignInCommand(
  shell: AgentStartupShell,
  head: readonly string[] | null
): string {
  const login =
    head && head.join(' ') !== 'claude'
      ? renderSignInArgv([...head, 'auth', 'login'], shell, 'exec')
      : null
  if (shell === 'powershell') {
    return [
      "& { $names = @('CLAUDE_CONFIG_DIR', 'ORCA_CLAUDE_INJECTED_CONFIG_DIR', 'ORCA_CLAUDE_PROFILE_POINTER'); $saved = @{};",
      "foreach ($name in $names) { $saved[$name] = [Environment]::GetEnvironmentVariable($name, 'Process') };",
      'try { if ($env:ORCA_CLAUDE_INJECTED_CONFIG_DIR -and $env:CLAUDE_CONFIG_DIR -eq $env:ORCA_CLAUDE_INJECTED_CONFIG_DIR) {',
      'if ($env:ORCA_CLAUDE_USER_CONFIG_DIR) { $env:CLAUDE_CONFIG_DIR = $env:ORCA_CLAUDE_USER_CONFIG_DIR }',
      'else { Remove-Item Env:CLAUDE_CONFIG_DIR -ErrorAction SilentlyContinue } };',
      'Remove-Item Env:ORCA_CLAUDE_INJECTED_CONFIG_DIR, Env:ORCA_CLAUDE_PROFILE_POINTER -ErrorAction SilentlyContinue;',
      // Why: a bare `claude` would reach the selected-profile function, so resolve the program past it.
      !head || /^claude$/i.test(head[0])
        ? `& (Get-Command claude -CommandType Application,ExternalScript -ErrorAction Stop | Select-Object -First 1).Source ${[...(head?.slice(1) ?? []), 'auth', 'login'].map((word) => quoteSignInWord(word, shell)).join(' ')}`
        : login?.startsWith('& ')
          ? login
          : `& ${login}`,
      '} finally { foreach ($name in $names) { if ($null -eq $saved[$name]) {',
      'Remove-Item -LiteralPath "Env:$name" -ErrorAction SilentlyContinue',
      "} else { [Environment]::SetEnvironmentVariable($name, $saved[$name], 'Process') } } } }"
    ].join(' ')
  }
  if (shell === 'cmd') {
    // Why parentheses: cmd makes every `&` command after an `if` part of its body, and login must always run.
    return (
      '(if defined ORCA_CLAUDE_INJECTED_CONFIG_DIR if "%CLAUDE_CONFIG_DIR%"=="%ORCA_CLAUDE_INJECTED_CONFIG_DIR%" ' +
      '(if defined ORCA_CLAUDE_USER_CONFIG_DIR (set "CLAUDE_CONFIG_DIR=%ORCA_CLAUDE_USER_CONFIG_DIR%") else (set "CLAUDE_CONFIG_DIR="))) ' +
      `& set "ORCA_CLAUDE_INJECTED_CONFIG_DIR=" & set "ORCA_CLAUDE_PROFILE_POINTER=" & ${login ?? 'claude auth login'}`
    )
  }
  const script =
    'if [ -n "${ORCA_CLAUDE_INJECTED_CONFIG_DIR:-}" ] && [ "${CLAUDE_CONFIG_DIR:-}" = "$ORCA_CLAUDE_INJECTED_CONFIG_DIR" ]; then ' +
    'if [ -n "${ORCA_CLAUDE_USER_CONFIG_DIR:-}" ]; then export CLAUDE_CONFIG_DIR="$ORCA_CLAUDE_USER_CONFIG_DIR"; else unset CLAUDE_CONFIG_DIR; fi; fi; ' +
    `unset ORCA_CLAUDE_INJECTED_CONFIG_DIR ORCA_CLAUDE_PROFILE_POINTER; exec ${login ?? 'claude auth login'}`
  return `sh -c ${quoteStartupArg(script, shell)}`
}

/** The shell line that installs `agent` on a host of `hostPlatform`; null when unknown or without one. */
export function agentSessionInstallCommand(
  agent: string | undefined,
  hostPlatform: string | null | undefined
): string | null {
  const entry = agentSessionSetupFor(agent)
  if (!hostPlatform || !entry) {
    return null
  }
  if (hostPlatform === 'win32') {
    // Why powershell.exe: one line that runs the same from PowerShell, cmd and Git Bash terminals.
    return 'windowsInstallScript' in entry
      ? `powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "irm ${entry.windowsInstallScript} | iex"`
      : null
  }
  return 'installCommand' in entry ? entry.installCommand : null
}
