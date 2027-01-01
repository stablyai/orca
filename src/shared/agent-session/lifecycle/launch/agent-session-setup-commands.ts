import { TUI_AGENT_DISPLAY_NAMES } from '../../../agent-launch/catalog/tui-agent-display-names'
import type { AgentSessionAccountKind } from '../../failures/agent-session-availability'
import {
  quoteStartupArg,
  type AgentStartupShell
} from '../../../agent-launch/startup/tui-agent-startup-shell'
import { encodePowerShellCommand } from '../../../shell/launch/powershell-command-encoding'
import {
  isSafeSignInWord,
  isStockSignInProgramOnly,
  renderSignInArgv,
  resolveSignInOverrideHead
} from './agent-session-sign-in-override'

/** How a chat host installs and signs in each agent. `installCommand` is a POSIX shell line; `windowsInstallScript` is the official PowerShell installer, `windowsInstallCommand` a line every Windows shell runs, and `windowsPowerShellInstallCommand` a PowerShell line for installers that publish no .ps1; without any of them, `installPage` says how. */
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
  {
    agent: 'pi',
    loginCommand: ['pi'],
    slashCommand: '/login',
    installCommand: 'curl -fsSL https://pi.dev/install.sh | sh',
    windowsInstallScript: 'https://pi.dev/install.ps1'
  },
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
    installCommand: 'curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash',
    installPage: 'https://hermes-agent.nousresearch.com/docs/'
  },
  {
    agent: 'kiro',
    loginCommand: ['kiro-cli', 'login'],
    remoteLoginCommand: ['kiro-cli', 'login', '--use-device-flow'],
    installCommand: 'curl -fsSL https://cli.kiro.dev/install | bash',
    installPage: 'https://kiro.dev/docs/cli/'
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
    installCommand: 'npm install -g @augmentcode/auggie',
    installPage: 'https://docs.augmentcode.com/cli/overview'
  },
  {
    agent: 'kilo',
    loginCommand: ['kilo', 'auth', 'login'],
    installCommand: 'curl -fsSL https://kilo.ai/cli/install | bash',
    installPage: 'https://kilo.ai/docs/cli'
  },
  {
    agent: 'mimo-code',
    loginCommand: ['mimo', 'auth', 'login'],
    installCommand: 'curl -fsSL https://mimo.xiaomi.com/install | bash',
    windowsInstallScript: 'https://mimo.xiaomi.com/install.ps1'
  },
  {
    agent: 'minimax-code',
    loginCommand: ['mcode', 'login'],
    installCommand:
      'npm install -g @minimax-ai/code --allow-scripts=@minimax-ai/code,better-sqlite3',
    installPage: 'https://agent.minimax.io/download'
  },
  {
    agent: 'muse',
    loginCommand: ['muse', 'login'],
    installCommand: 'curl -fsSL https://dev.meta.ai/install.sh | bash',
    windowsInstallScript: 'https://dev.meta.ai/install.ps1'
  },
  {
    agent: 'gemini',
    loginCommand: ['gemini'],
    slashCommand: '/auth',
    installCommand: 'npm install -g @google/gemini-cli',
    windowsInstallCommand: 'npm.cmd install -g @google/gemini-cli'
  },
  {
    agent: 'droid',
    loginCommand: ['droid'],
    slashCommand: '/login',
    installCommand: 'curl -fsSL https://app.factory.ai/cli | sh',
    installPage: 'https://docs.factory.ai/cli/getting-started/quickstart'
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
  {
    agent: 'cline',
    loginCommand: ['cline', 'auth'],
    installCommand: 'npm install -g cline',
    installPage: 'https://docs.cline.bot/cline-cli/overview'
  },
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
    installCommand: 'npm install -g @tencent-ai/codebuddy-code',
    installPage: 'https://www.codebuddy.ai/cli'
  },
  // `dsh web` opens the local Models & credentials UI; users can also set DEEPSEEK_API_KEY.
  {
    agent: 'dsh',
    loginCommand: ['dsh', 'web'],
    installCommand: 'npm install -g @deepseek-ai/dsh',
    installPage: 'https://deepseek-harness.github.io/deepseek-harness/'
  },
  {
    agent: 'qoder-cn',
    loginCommand: ['qoderclicn'],
    slashCommand: '/login',
    installCommand: 'curl -fsSL https://qoder.com.cn/install | bash',
    windowsInstallScript: 'https://qoder.com.cn/install.ps1'
  },
  // An `agy` login signs in only chats on agy's own home (`system`); Orca's homes keep their own.
  {
    agent: 'antigravity',
    loginCommand: [],
    systemLoginCommand: ['agy'],
    loginEnv: { AGY_CLI_DISABLE_AUTO_UPDATE: 'true' },
    installCommand: 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
    windowsInstallScript: 'https://antigravity.google/cli/install.ps1'
  },
  {
    agent: 'mistral-vibe',
    // Signs in via Mistral AI Studio OAuth (browser-auth) or MISTRAL_API_KEY.
    loginCommand: ['vibe-acp', '--setup'],
    // The documented POSIX install; it bootstraps uv itself, so it works without a prior uv.
    installCommand: 'curl -LsSf https://mistral.ai/vibe/install.sh | bash',
    // Vibe publishes no install.ps1; bootstrap uv, then install vibe through it.
    // uv's installer edits only the registry PATH, not the running session, so call uv.exe by
    // its install path; double quotes let PowerShell expand $env:USERPROFILE, and the whole line
    // runs via -EncodedCommand, so no quoting is lost whatever shell types it in.
    // uv's tool bin is %USERPROFILE%\.local\bin, which installDirectories already searches on win32.
    windowsPowerShellInstallCommand:
      'irm https://astral.sh/uv/install.ps1 | iex; & "$env:USERPROFILE/.local/bin/uv.exe" tool install --python 3.12 mistral-vibe'
  },
  {
    agent: 'zcode',
    loginCommand: ['zcode', 'login'],
    installCommand: 'npm install -g zcode-app-cli',
    installPage: 'https://zcode.z.ai/en/docs'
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
  const head = resolveSignInOverrideHead(options)
  if (entry.agent === 'claude' && options.account === 'system') {
    return options.shell === null ? null : claudeSystemSignInCommand(options.shell ?? 'posix', head)
  }
  const argv = signInStockArgv(entry, options)
  if (argv.length === 0) {
    return null
  }
  const effectiveHead = isStockSignInProgramOnly(head, argv[0], options.shell) ? null : head
  return effectiveHead
    ? renderSignInArgv([...effectiveHead, ...argv.slice(1)], options.shell, 'line')
    : renderSignInArgv(argv, options.shell)
}

const LEADING_ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/

/** Formats a custom ACP agent's configured sign-in argv for `shell`; `shell: null` is an unknown Windows shell. */
export function customAgentSignInCommand(
  tokens: readonly string[] | null,
  shell: AgentStartupShell | null
): string | null {
  if (!tokens?.length) {
    return null
  }
  const programIndex =
    shell === 'posix' ? tokens.findIndex((token) => !LEADING_ENV_ASSIGNMENT.test(token)) : 0
  const program = tokens[programIndex]
  if (!program || program.startsWith('-')) {
    return null
  }
  if (shell === null) {
    return renderSignInArgv(tokens, null)
  }
  const quoteWord = (word: string): string =>
    isSafeSignInWord(word, shell) ? word : quoteStartupArg(word, shell)
  const assignments = tokens.slice(0, programIndex).map((token) => {
    const valueStart = token.indexOf('=') + 1
    return token.slice(0, valueStart) + quoteWord(token.slice(valueStart))
  })
  // Why: only the program's `~/` is this host's home; in `ssh host ~/bin/x` it is the remote one.
  return [
    ...assignments,
    renderSignInArgv([program], shell, shell === 'posix' ? undefined : 'line'),
    ...tokens.slice(programIndex + 1).map(quoteWord)
  ].join(' ')
}

/** Human-readable command label for the sign-in hint, omitting shell-dispatch wrappers. */
export function agentSessionSignInDisplayCommand(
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
  if (!entry || (options.account === 'managed' && entry.agent !== 'claude')) {
    return null
  }
  const argv = signInStockArgv(entry, options)
  if (argv.length === 0) {
    return null
  }
  const head = resolveSignInOverrideHead(options)
  const effectiveHead = isStockSignInProgramOnly(head, argv[0], options.shell) ? null : head
  return effectiveHead ? [...effectiveHead, ...argv.slice(1)].join(' ') : argv.join(' ')
}

function signInStockArgv(
  entry: (typeof AGENT_SESSION_SETUP_COMMANDS)[number],
  options: { account?: AgentSessionAccountKind; remote: boolean }
): readonly string[] {
  return options.account === 'system' && 'systemLoginCommand' in entry
    ? entry.systemLoginCommand
    : options.remote && 'remoteLoginCommand' in entry
      ? entry.remoteLoginCommand
      : entry.loginCommand
}

/** `agentSession.signInEnv`: the account home the chat's launch pins, for its sign-in terminal. */
export type AgentSessionSignInEnv = { env: Record<string, string> }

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
    head && !isStockSignInProgramOnly(head, 'claude', shell)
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
      login ??
        '& (Get-Command claude -CommandType Application,ExternalScript -ErrorAction Stop | Select-Object -First 1).Source auth login',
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
    if ('windowsInstallCommand' in entry) {
      return entry.windowsInstallCommand
    }
    // Why powershell.exe: one line that runs the same from PowerShell, cmd and Git Bash terminals.
    if ('windowsInstallScript' in entry) {
      return `powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "irm ${entry.windowsInstallScript} | iex"`
    }
    if ('windowsPowerShellInstallCommand' in entry) {
      // EncodedCommand keeps the script intact whatever Windows shell types it in; cmd.exe does
      // not expand $env: inside a -Command argument.
      return `powershell.exe -NoProfile -ExecutionPolicy Bypass -EncodedCommand ${encodePowerShellCommand(entry.windowsPowerShellInstallCommand)}`
    }
    return null
  }
  return 'installCommand' in entry ? entry.installCommand : null
}

/** The maker's page on installing `agent`, for a host `agentSessionInstallCommand` has no line for. */
export function agentSessionInstallPage(agent: string | undefined): string | null {
  const entry = agentSessionSetupFor(agent)
  return entry && 'installPage' in entry ? entry.installPage : null
}
