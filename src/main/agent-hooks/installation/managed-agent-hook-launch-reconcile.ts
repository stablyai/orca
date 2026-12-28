import { normalizeAgentHookWriteTarget } from '#shared/agent-hook-listener/configuration/agent-hook-consent'
import type { AgentHookTarget } from '#shared/agent-hook-listener/configuration/agent-hook-types'
import { isAgentStatusHooksEnabledForAgent } from '#shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { isManagedAgentHookTarget } from '#shared/agent-hook-listener/configuration/managed-agent-hook-targets'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { AGENT_PROMPT_FLAGS } from '#shared/agent-launch/catalog/agent-prompt-flags'
import { TUI_AGENT_CONFIG } from '#shared/agent-launch/catalog/tui-agent-config'
import {
  extractAgentLaunchCommand,
  recognizeAgentLaunchCommand
} from '#shared/agent-launch/startup/agent-command-line-intent'
import { unwrapAgentCommandSlice } from '#shared/agent-launch/startup/agent-command-setup-prefix'
import { codexArgsStartTui } from '#shared/agent-launch/startup/codex-shared-server-command'
import { unwrapCodexStartupImageCommand } from '#shared/agent-launch/startup/codex-startup-image-command'
import { resolveSetupAgentSequenceLaunchCommand } from '#shared/agent-launch/startup/setup-agent-sequencing'
import {
  scanInterpreterArgv,
  tokenizeCommandLine
} from '#shared/agent-status/process/agent-command-line-entrypoint'
import { recognizeAgentProcess } from '#shared/agent-status/process/agent-process-recognition'
import { isHeadlessOneShotAgentCommand } from '#shared/agent-status/process/agent-headless-command'
import {
  agentArgOptionTokens,
  agentRequiredValueOptions
} from '#shared/agent-session/options/launch/agent-session-option-agent-args'
import { envProgramIndex } from '#shared/shell/launch/command-environment'
import { getCommandTokenPathBasename } from '#shared/shell/command-resolution/command-token-scanner'
import { isOpenCodeRunCommand } from '#shared/agent-status/process/opencode-headless-command'
import { isPrintModeHeadlessOneShotCommand } from '#shared/agent-status/process/print-mode-headless-command'
import { getAppEnvironment, hasAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { findOptionOccurrence } from '#shared/cli/command-option-occurrence'
import { resolveLocalWindowsAgentStartupShell } from '#shared/shell/launch/windows-terminal-shell'
import { getClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { CODEX_NATIVE_BASENAME } from '../../codex/structured/launch/codex-cli-static-wrappers'
import { isHookStartupQuitting, pendingAgentHookBirthProof } from './agent-hook-birth-proof'
import { withTimeoutResult } from '#shared/concurrency/promise-timeout-fallback'
import { pendingLoginShellAgentHomes } from './agent-home-login-shell'
import { recordManagedHookInstallFailure } from './install-telemetry'
import type { installManagedAgentHooks } from './managed-agent-hook-controls'

type LaunchHookSettings = Parameters<typeof installManagedAgentHooks>[0] | undefined

const OPEN_CODE_TOOLS =
  'acp api auth debug export import machine mcp models pair plugin reload serve service session stats uninstall update upgrade web'.split(
    ' '
  )
const NON_INTERACTIVE_COMMANDS: Partial<Record<TuiAgent, readonly string[]>> = {
  claude:
    'accept-program agents auth auto-mode doctor gateway import install logs mcp plugin plugins purge rm setup-token update upgrade'.split(
      ' '
    ),
  opencode: OPEN_CODE_TOOLS,
  opencode2: OPEN_CODE_TOOLS,
  pi: 'auth config install list mcp remove uninstall update'.split(' '),
  omp: 'acp agents anonymize auth bash bench clip commit completions config debug gc install login models plugin setup stats update usage'.split(
    ' '
  ),
  grok: 'agent completions doctor du export help inspect login logout mcp models plugin setup trace update usage version worker'.split(
    ' '
  ),
  antigravity: ['acp', 'install', 'login', 'logout', 'mcp', 'models', 'server', 'update'],
  cursor:
    'about create-chat help install-shell-integration login logout ls mcp models plugin uninstall-shell-integration update worker'.split(
      ' '
    ),
  copilot:
    'app completion config help init instruction login lsp mcp memories plugin sandbox sessions skill update version workflow'.split(
      ' '
    ),
  droid: ['exec'],
  muse: ['login', 'logout', 'serve', 'usage'],
  zcode: ['app-server', '__zcode-plugin-host'],
  gemini: ['extensions', 'hooks', 'mcp', 'skills'],
  'qwen-code':
    'auth batch channel daemon extensions hooks mcp memory review sandbox serve sessions update'.split(
      ' '
    ),
  hermes: ['acp', 'gateway', 'model', 'profile', 'setup'],
  kimi: 'acp app doctor export import-sessions install-desktop login migrate provider rc remote session update upgrade vis web'.split(
    ' '
  )
}

const OPEN_CODE_VALUES = ['--log-level', '--server', '--model', '-m', '--session', '-s', '--agent']

// Additional values that can precede a subcommand, such as hermes --profile work gateway.
const COMMAND_VALUE_OPTIONS: Partial<Record<TuiAgent, readonly string[]>> = {
  claude: ['--resume', '-r', '--worktree', '-w'],
  opencode: OPEN_CODE_VALUES,
  opencode2: OPEN_CODE_VALUES,
  hermes: ['--profile', '-p', '--model', '-m', '--provider'],
  copilot: ['--model', '--agent', '--resume'],
  pi: ['--mode'],
  grok: ['--model', '-m', '--resume'],
  kimi: ['--model', '-m', '--resume']
}

// A prompt or required flag value can itself read "--print".
function maskOptionValues(agent: TuiAgent, words: string[]): void {
  const config = TUI_AGENT_CONFIG[agent]
  const mode = config.promptInjectionMode
  const marker =
    mode === 'argv'
      ? config.draftPromptFlag
      : mode === 'hermes-query'
        ? '--query'
        : mode !== 'stdin-after-start'
          ? AGENT_PROMPT_FLAGS[mode]
          : undefined
  const required = agentRequiredValueOptions(agent)
  for (let i = 1; i < words.length - 1 && words[i] !== '--'; i++) {
    const option = words[i]
    if (
      option === marker ||
      (agent === 'hermes' && option === '-q') ||
      (agent === 'copilot' && option === '--interactive') ||
      (agent === 'antigravity' && (option === '-i' || option === '-prompt-interactive'))
    ) {
      words[++i] = ''
    } else if (required.includes(option)) {
      i++
      if (words[i].startsWith('-')) {
        words[i] = ''
      }
    }
  }
}

function isAgentToolCommand(agent: TuiAgent, args: readonly string[]): boolean {
  const excluded = NON_INTERACTIVE_COMMANDS[agent]
  if (!excluded) {
    return false
  }
  const required = agentRequiredValueOptions(agent)
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (!arg.startsWith('-')) {
      return excluded.includes(arg)
    }
    if (required.includes(arg) || COMMAND_VALUE_OPTIONS[agent]?.includes(arg)) {
      i++
    }
  }
  return false
}

function executableName(token: string): string {
  return getCommandTokenPathBasename(token)
    .toLowerCase()
    .replace(/\.(exe|cmd|bat|ps1)$/, '')
}

function agentInvocationTokens(command: string): string[] {
  const tokens = tokenizeCommandLine(command)
  let index = envProgramIndex(tokens)
  if (tokens[index] === 'command' || tokens[index] === 'exec') {
    index++
  }
  const name = executableName(tokens[index] ?? '')
  const directRunner = name === 'npx' || name === 'bunx'
  if (name === 'direnv' && tokens[index + 1] === 'exec') {
    index += 3
  } else if (
    directRunner ||
    (['npm', 'pnpm', 'yarn', 'bun', 'mise', 'uv'].includes(name) &&
      ['exec', 'dlx', 'x', 'run'].includes(tokens[index + 1]))
  ) {
    index += directRunner ? 1 : 2
    if (tokens[index] === '-y' || tokens[index] === '--yes') {
      index++
    }
    // A launcher's separator belongs to it, e.g. mise exec node@24 -- codex.
    if (name === 'mise' || ['-p', '--package'].includes(tokens[index])) {
      const separator = tokens.indexOf('--', index)
      if (separator !== -1) {
        index = separator
      }
    }
    if (tokens[index] === '--') {
      index++
    }
    const pkg = tokens[index]?.replace(/@[^/@]+$/, '')
    if (pkg) {
      tokens[index] = pkg === '@anthropic-ai/claude-code' ? 'claude' : pkg
    }
  }
  const program = tokens.slice(index)
  const entry = scanInterpreterArgv(program, executableName(program[0] ?? ''))
  if (entry && 'index' in entry) {
    program[entry.index] = entry.token.replace(/\.(?:[mc]?js|pyw?)$/i, '')
    return program.slice(entry.index)
  }
  return program
}

function overrideInvocation(words: string[], override: string | undefined): string[] | undefined {
  if (!override?.trim()) {
    return undefined
  }
  const expected = agentInvocationTokens(extractAgentLaunchCommand(override.trim()))
  if (!expected.length || !expected.every((token, i) => token === words[i])) {
    return undefined
  }
  const separator = expected.indexOf('--')
  return separator !== -1 && expected[separator + 1] ? words.slice(separator + 1) : words
}

function launchesInteractiveSession(agent: TuiAgent, words: string[]): boolean {
  const args = agentArgOptionTokens(words.slice(1))
  const flags = ['--help', '-h', '--version', '-V', '--print', '--acp', '--list-models']
  if (
    [
      'claude',
      'openclaude',
      'pi',
      'omp',
      'copilot',
      'opencode',
      'opencode2',
      'qwen-code',
      'gemini',
      'cursor',
      'grok'
    ].includes(agent)
  ) {
    flags.push('-v')
  }
  if (agent === 'claude') {
    flags.push('--init-only', '--bare')
  } else if (agent === 'amp') {
    flags.push('-x', '--execute')
  } else if (agent === 'grok') {
    flags.push('-p', '--single', '--prompt-file', '--prompt-json')
  } else if (agent === 'hermes') {
    if (!args.includes('--tui')) {
      flags.push('-q', '--query')
    }
  } else if (agent === 'antigravity') {
    if (args.some((arg) => /^-(?:p|prompt|print)(?:=|$)/.test(arg))) {
      return false
    }
    flags.push('--prompt')
  } else if (['gemini', 'qwen-code', 'copilot', 'kimi'].includes(agent)) {
    flags.push('-p', '--prompt')
    if (agent === 'qwen-code' || agent === 'gemini') {
      flags.push('-l', '--list-extensions', '--list-sessions', '--delete-session')
    }
  } else if (agent === 'pi' || agent === 'omp') {
    flags.push('--export')
  } else if (agent === 'cursor') {
    flags.push('-p')
  }
  if (findOptionOccurrence(args, flags, true, agentRequiredValueOptions(agent))) {
    return false
  }
  if (agent === 'codex') {
    return codexArgsStartTui(args)
  }
  if (isAgentToolCommand(agent, args) || isHeadlessOneShotAgentCommand(agent, words)) {
    return false
  }
  if (agent === 'opencode' || agent === 'opencode2') {
    return !isOpenCodeRunCommand(words)
  }
  if (agent === 'pi' || agent === 'omp') {
    const mode = findOptionOccurrence(args, ['--mode'], true)?.value
    return (
      mode !== 'rpc' &&
      mode !== 'json' &&
      mode !== 'acp' &&
      !isPrintModeHeadlessOneShotCommand(words)
    )
  }
  return true
}

/** Only an agent pane requests hooks. A plain shell can run arbitrary commands, including CLI probes. */
export function terminalHookAgent(
  planned: TuiAgent | undefined,
  command: string | undefined,
  env: NodeJS.ProcessEnv | undefined,
  shellPath?: string,
  getSettings?: () => LaunchHookSettings
): TuiAgent | undefined {
  const target = planned && normalizeAgentHookWriteTarget(planned)
  if (!target || !planned) {
    return undefined
  }
  const startup = resolveSetupAgentSequenceLaunchCommand(env ?? {}, command)?.trim()
  // Renderer-delivered startup commands have only a launch identity here.
  if (!startup) {
    return planned
  }
  const shell =
    resolveLocalWindowsAgentStartupShell({
      platform: process.platform,
      isRemote: false,
      terminalWindowsShell: shellPath
    }) ?? 'posix'
  const { start, end } = unwrapAgentCommandSlice(startup, shell)
  const invocation = unwrapCodexStartupImageCommand(
    extractAgentLaunchCommand(startup.slice(start, end))
  )
  let words = agentInvocationTokens(invocation)
  if (!words.length) {
    return undefined
  }
  let program =
    recognizeAgentLaunchCommand(invocation, { includeHeadlessOneShot: true })?.agent ??
    recognizeAgentProcess(words[0])?.agent
  // Process recognition also matches arbitrary codex-* and grok-* names in process tables.
  const name = executableName(words[0])
  if (
    !program ||
    (name.startsWith('codex-') && !CODEX_NATIVE_BASENAME.test(name)) ||
    (name.startsWith('grok-') && !/^grok-(?:cli$|\d|linux-|darwin-|win32-)/.test(name))
  ) {
    const configured = overrideInvocation(words, getSettings?.()?.agentCmdOverrides?.[planned])
    if (!configured) {
      return undefined
    }
    words = configured
    program = recognizeAgentProcess(words[0])?.agent
  }
  if (
    (program && normalizeAgentHookWriteTarget(program) !== target) ||
    (program === 'claude-agent-teams' && words[1]?.toLowerCase() !== 'claude-teams') ||
    (program === 'qoder' &&
      executableName(words[0]) === 'qoder' &&
      words[1] &&
      !words[1].startsWith('-'))
  ) {
    return undefined
  }
  maskOptionValues(target, words)
  if (!launchesInteractiveSession(target, words)) {
    return undefined
  }
  return planned
}

async function installForTerminal(
  getSettings: () => LaunchHookSettings,
  agent: AgentHookTarget
): Promise<void> {
  try {
    if (agent === 'grok' || agent === 'kiro') {
      await pendingLoginShellAgentHomes()
    }
    const { installManagedAgentHooks } = await import('./managed-agent-hook-controls')
    const settings = getSettings()
    if (!settings) {
      return
    }
    await installManagedAgentHooks(settings, {
      agents: [agent],
      probeHelper: true,
      claudeProfile: agent === 'claude' ? getClaudeProfileRouter() : undefined,
      shouldHydrateShellPath: hasAppEnvironment() && getAppEnvironment().isPackaged(),
      onInstallError: recordManagedHookInstallFailure,
      shouldContinue: () =>
        !isHookStartupQuitting() && isAgentStatusHooksEnabledForAgent(getSettings(), agent)
    })
  } catch (error) {
    console.warn('[agent-hooks] failed to install managed hooks for agent launch:', error)
  }
}

export async function reconcileManagedAgentHooksForLaunch(
  getSettings: () => LaunchHookSettings,
  launchAgent: TuiAgent
): Promise<void> {
  const agent = normalizeAgentHookWriteTarget(launchAgent)
  // Codex prepares the selected home separately. Plugins are scoped by the PTY environment.
  if (!agent || agent === 'codex' || !isManagedAgentHookTarget(agent)) {
    return
  }
  await pendingAgentHookBirthProof()
  if (!isAgentStatusHooksEnabledForAgent(getSettings(), launchAgent)) {
    return
  }
  // A slow CLI or profile check can finish after launch, still serialized with any later opt-out.
  const ready = await withTimeoutResult(installForTerminal(getSettings, agent), 3_000)
  if (!ready.ok) {
    console.warn(
      `[agent-hooks] ${agent} hook setup is still running after 3s. This session may miss live status.`
    )
  }
}
