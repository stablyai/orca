import {
  findAgentExecutableIndex,
  isAgentExecutableToken,
  unwrapAgentCommandSlice
} from '../../../shared/agent-launch/startup/agent-executable-args'
import {
  tokenizeStartupCommand,
  type AgentStartupShell
} from '../../../shared/agent-launch/startup/tui-agent-startup-shell'
import { codexArgsMcpServerNames } from '../../codex/structured/launch/codex-structured-launch-args'
import { createWorkerLifecycleConfigOverrides } from './worker-lifecycle-codex-config-overrides'

export const SERVER_NAME = 'orca_worker_lifecycle'
const valueOptions = new Set([
  '-a',
  '--ask-for-approval',
  '-s',
  '--sandbox',
  '-m',
  '--model',
  '-i',
  '--image'
])
const switches = new Set(['--no-daemon', '--no-alt-screen'])
const subcommands = new Set([
  'resume',
  'fork',
  'exec',
  'e',
  'review',
  'app-server',
  'mcp',
  'mcp-server',
  'login',
  'logout',
  'sandbox',
  'completion',
  'debug',
  'apply',
  'cloud',
  'features'
])
export function unsupported(): never {
  throw new Error(
    'Worker lifecycle requires a fresh local macOS terminal with a plain Codex launch.'
  )
}

export function collision(): never {
  throw new Error(
    'Worker lifecycle MCP configuration is already defined or cannot be checked safely.'
  )
}

function requireOnce(required: Set<string>, key: string): void {
  if (required.has(key)) {
    unsupported()
  }
  required.add(key)
}

const passiveConfigKeys = new Set([
  'model',
  'model_provider',
  'model_providers',
  'model_reasoning_effort',
  'model_reasoning_summary',
  'model_verbosity',
  'personality',
  'hide_agent_reasoning',
  'show_raw_agent_reasoning',
  'history',
  'tui',
  'notice',
  'projects',
  'mcp_servers',
  'analytics',
  'feedback',
  'check_for_update_on_startup',
  'cli_auth_credentials_store',
  'forced_login_method',
  'forced_chatgpt_workspace_id',
  'desktop',
  'hooks',
  'marketplaces',
  'notify',
  'plugins',
  'service_tier',
  'shell_environment_policy'
])

/** Unknown configuration cannot establish the legacy sandbox's writable-root closure. */
export function assertKnownCodexPolicy(config: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(config)) {
    if (key === 'disable_paste_burst' && typeof value === 'boolean') {
      continue
    }
    if (passiveConfigKeys.has(key)) {
      continue
    }
    if (key === 'sandbox_mode' && value === 'workspace-write') {
      continue
    }
    if (key === 'approval_policy' && value === 'on-request') {
      continue
    }
    if (key === 'approvals_reviewer' && value === 'user') {
      continue
    }
    if (
      key === 'features' &&
      value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      Object.entries(value).every(
        ([feature, enabled]) => feature === 'js_repl' && typeof enabled === 'boolean'
      )
    ) {
      continue
    }
    if (key === 'sandbox_workspace_write') {
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        unsupported()
      }
      for (const [field, setting] of Object.entries(value)) {
        if (field === 'writable_roots' && Array.isArray(setting) && setting.length === 0) {
          continue
        }
        if (field === 'network_access' && setting === false) {
          continue
        }
        if (
          ['exclude_tmpdir_env_var', 'exclude_slash_tmp'].includes(field) &&
          typeof setting === 'boolean'
        ) {
          continue
        }
        unsupported()
      }
      continue
    }
    unsupported()
  }
}

function hasShellExpansion(word: string): boolean {
  let quote: string | null = null
  for (let i = 0; i < word.length; i++) {
    const char = word[i]
    if (quote === "'") {
      if (char === "'") {
        quote = null
      }
    } else if (char === '\\') {
      i++
    } else if (char === quote) {
      quote = null
    } else if (char === '"' || (quote === null && char === "'")) {
      quote = char
    } else if ('$`'.includes(char) || (quote === null && '*?[]{}()~'.includes(char))) {
      return true
    }
  }
  return false
}

export function plainArguments(
  command: string,
  shell: AgentStartupShell
): { tokens: string[]; probeArgs: string[] } {
  if (['\0', '\r', '\n'].some((char) => command.includes(char))) {
    unsupported()
  }
  const slice = unwrapAgentCommandSlice(command, shell)
  if (slice.start !== 0 || slice.end !== command.length) {
    unsupported()
  }
  const parsed = tokenizeStartupCommand(command, shell)
  if (!parsed.ok || parsed.tokens.length === 0) {
    unsupported()
  }
  const index = findAgentExecutableIndex(parsed.tokens, shell, (token) =>
    isAgentExecutableToken(token, ['codex'])
  )
  if (index !== 0) {
    unsupported()
  }
  let previousEnd = 0
  for (const span of parsed.spans) {
    if (
      span.divergesFromShell ||
      hasShellExpansion(command.slice(span.start, span.end)) ||
      !/^[ \t]*$/.test(command.slice(previousEnd, span.start))
    ) {
      unsupported()
    }
    previousEnd = span.end
  }
  if (!/^[ \t]*$/.test(command.slice(previousEnd))) {
    unsupported()
  }
  const args = parsed.tokens.slice(1)
  const required = new Set<string>()
  const config = createWorkerLifecycleConfigOverrides(args, {
    serverName: SERVER_NAME,
    required,
    unsupported,
    collision
  })
  let prompt = false
  let promptIndex = -1
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--') {
      if (args.length - i > 2 || prompt) {
        unsupported()
      }
      break
    }
    if (arg === '-c' || arg === '--config') {
      if (args[i + 1] === undefined) {
        collision()
      }
      config.visit(args[++i], i - 1, i)
      continue
    }
    if (arg.startsWith('-c') && !arg.startsWith('--')) {
      config.visit(arg.slice(2).replace(/^=/, ''), i)
      continue
    }
    if (arg.startsWith('--config=')) {
      config.visit(arg.slice('--config='.length), i)
      continue
    }
    const option = arg.startsWith('--') ? arg.split('=', 1)[0] : arg.slice(0, 2)
    if (valueOptions.has(option)) {
      const inline = arg !== option
      if (!inline && args[++i] === undefined) {
        unsupported()
      }
      const value = inline ? arg.slice(option.length).replace(/^=/, '') : args[i]
      if (option === '-a' || option === '--ask-for-approval') {
        if (value !== 'on-request') {
          unsupported()
        }
        requireOnce(required, 'approval')
      }
      if (option === '-s' || option === '--sandbox') {
        if (value !== 'workspace-write') {
          unsupported()
        }
        requireOnce(required, 'sandbox')
      }
      continue
    }
    if (switches.has(arg)) {
      continue
    }
    if (arg.startsWith('-') || subcommands.has(arg) || prompt) {
      unsupported()
    }
    prompt = true
    promptIndex = i
  }
  const probeArgs = config.probeArguments(promptIndex)
  if (codexArgsMcpServerNames(probeArgs).includes(SERVER_NAME)) {
    collision()
  }
  if (required.size !== 3) {
    unsupported()
  }
  return { tokens: parsed.tokens, probeArgs }
}
