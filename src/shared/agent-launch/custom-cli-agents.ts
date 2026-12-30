import { isPlainRecord } from '../validation/plain-record'
import { isTuiAgent } from './catalog/tui-agent-config'
import {
  quoteStartupArg,
  resolveStartupShell,
  type AgentStartupShell
} from './startup/tui-agent-startup-shell'
import {
  buildSleepingAgentLaunchConfig,
  type SleepingAgentLaunchConfig
} from '../agent-session/lifecycle/resume/sleeping-agent-launch-config'

const CUSTOM_CLI_AGENT_ID_PATTERN = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/
const CUSTOM_CLI_ICON_MAX_URL_LENGTH = 65_536
const SVG_DATA_URL_PREFIX = 'data:image/svg+xml'

function isReservedCustomCliAgentId(id: string): boolean {
  return id === 'dsb' || isTuiAgent(id)
}

export function isValidCustomCliAgentId(id: string): boolean {
  return CUSTOM_CLI_AGENT_ID_PATTERN.test(id) && !isReservedCustomCliAgentId(id)
}

export function isValidCustomCliIconUrl(value: string): boolean {
  const trimmed = value.trim()
  if (trimmed.length === 0 || trimmed.length > CUSTOM_CLI_ICON_MAX_URL_LENGTH) {
    return false
  }
  if (trimmed.startsWith(SVG_DATA_URL_PREFIX)) {
    return !trimmed.includes('\0') && !/[\r\n]/.test(trimmed)
  }
  try {
    const parsed = new URL(trimmed)
    return (
      parsed.protocol === 'https:' && parsed.username.length === 0 && parsed.password.length === 0
    )
  } catch {
    return false
  }
}

export const MAX_CUSTOM_CLI_AGENTS = 32
export const MAX_CUSTOM_CLI_ARGS = 64
export const MAX_CUSTOM_CLI_ENV = 64
export const CUSTOM_CLI_FIELD_LIMITS = {
  name: 80,
  command: 1024,
  arg: 4096,
  detectCmd: 256,
  expectedProcess: 128,
  envValue: 16_384,
  promptFlag: 64
} as const

export const CUSTOM_CLI_HOOK_PRESETS = [
  'none',
  'osc-7501',
  'http-status',
  'claude-hooks',
  'pi-extension'
] as const
export type CustomCliHookPreset = (typeof CUSTOM_CLI_HOOK_PRESETS)[number]

export const CUSTOM_CLI_PROMPT_MODES = ['stdin-after-start', 'argv', 'flag-prompt'] as const
export type CustomCliPromptInjectionMode = (typeof CUSTOM_CLI_PROMPT_MODES)[number]

export type CustomCliAgentConfig = {
  id: string
  name: string
  /** Executable command or path launched in the terminal tab. */
  command: string
  /** Default CLI arguments passed on launch. */
  args: string[]
  /** Optional executable name probed on PATH for installed detection; defaults to command. */
  detectCmd?: string
  /** Optional foreground process name recognized in terminal panes; defaults to detectCmd/command basename. */
  expectedProcess?: string
  /** Optional environment variables passed to the launched terminal session. */
  env?: Record<string, string>
  /** How initial prompts are delivered (default: stdin-after-start). */
  promptInjectionMode?: CustomCliPromptInjectionMode
  /** Flag token when promptInjectionMode === 'flag-prompt' (default: '-p'). */
  promptFlag?: string
  /** Optional live status hook integration preset (default: 'none'). */
  hookPreset?: CustomCliHookPreset
  /** Optional https:// or data:image/svg+xml icon URL. */
  iconUrl?: string
  /** True when iconUrl is monochrome and should follow foreground currentColor. */
  iconMonochrome?: boolean
}

export type CustomCliAgentsSettings = {
  customCliAgents?: CustomCliAgentConfig[]
}

export const CUSTOM_CLI_ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/
export const FORBIDDEN_CLI_ENV_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
export const CONTROL_NEWLINE_RE = /[\0\r\n]/
const PROCESS_EXT_RE = /\.(?:exe|cmd|bat|ps1)$/i
// cmd keeps % bare so %LOCALAPPDATA%\agent.exe still expands.
const SAFE_UNQUOTED_CMD_RE: Record<AgentStartupShell, RegExp> = {
  posix: /^[A-Za-z0-9_./][A-Za-z0-9_./-]*$/,
  powershell: /^(?:[A-Za-z]:[\\/])?[A-Za-z0-9_./\\][A-Za-z0-9_./\\-]*$/,
  cmd: /^[A-Za-z0-9_%./\\][A-Za-z0-9_@%+:./\\-]*$/
}

function readTrimmedString(
  value: unknown,
  maxLength: number,
  rejectNewlines = false
): string | null {
  if (typeof value !== 'string') {
    return null
  }
  const trimmed = value.trim()
  if (trimmed.length < 1 || trimmed.length > maxLength) {
    return null
  }
  if (rejectNewlines && CONTROL_NEWLINE_RE.test(trimmed)) {
    return null
  }
  return trimmed
}

function parseCustomCliArgs(raw: unknown): string[] | null {
  if (raw === undefined) {
    return []
  }
  if (!Array.isArray(raw) || raw.length > MAX_CUSTOM_CLI_ARGS) {
    return null
  }
  const args: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string' || item.length > CUSTOM_CLI_FIELD_LIMITS.arg) {
      return null
    }
    args.push(item)
  }
  return args
}

function parseCustomCliEnv(raw: unknown): Record<string, string> | undefined | null {
  if (raw === undefined) {
    return undefined
  }
  if (!isPlainRecord(raw)) {
    return null
  }
  const proto: unknown = Object.getPrototypeOf(raw)
  if (proto !== Object.prototype && proto !== null) {
    return null
  }
  const entries = Object.entries(raw)
  if (entries.length > MAX_CUSTOM_CLI_ENV) {
    return null
  }
  const env: Record<string, string> = {}
  for (const [key, value] of entries) {
    if (
      !CUSTOM_CLI_ENV_KEY_RE.test(key) ||
      FORBIDDEN_CLI_ENV_KEYS.has(key) ||
      typeof value !== 'string' ||
      value.length > CUSTOM_CLI_FIELD_LIMITS.envValue
    ) {
      return null
    }
    env[key] = value
  }
  return env
}

function parseCustomCliAgentConfig(raw: unknown): CustomCliAgentConfig | null {
  if (!isPlainRecord(raw)) {
    return null
  }
  if (typeof raw.id !== 'string') {
    return null
  }
  const id = raw.id.trim()
  if (!isValidCustomCliAgentId(id)) {
    return null
  }
  const name = readTrimmedString(raw.name, CUSTOM_CLI_FIELD_LIMITS.name)
  const command = readTrimmedString(raw.command, CUSTOM_CLI_FIELD_LIMITS.command, true)
  const args = parseCustomCliArgs(raw.args)
  if (!name || !command || !args) {
    return null
  }
  let detectCmd: string | undefined
  if (raw.detectCmd !== undefined) {
    const parsed = readTrimmedString(raw.detectCmd, CUSTOM_CLI_FIELD_LIMITS.detectCmd, true)
    if (!parsed) {
      return null
    }
    detectCmd = parsed
  }
  let expectedProcess: string | undefined
  if (raw.expectedProcess !== undefined) {
    const parsed = readTrimmedString(raw.expectedProcess, CUSTOM_CLI_FIELD_LIMITS.expectedProcess)
    if (!parsed) {
      return null
    }
    expectedProcess = parsed
  }
  const env = parseCustomCliEnv(raw.env)
  if (env === null) {
    return null
  }
  let promptInjectionMode: CustomCliPromptInjectionMode | undefined
  if (raw.promptInjectionMode !== undefined) {
    const matched = CUSTOM_CLI_PROMPT_MODES.find((mode) => mode === raw.promptInjectionMode)
    if (!matched) {
      return null
    }
    promptInjectionMode = matched
  }
  let promptFlag: string | undefined
  if (raw.promptFlag !== undefined) {
    const parsed = readTrimmedString(raw.promptFlag, CUSTOM_CLI_FIELD_LIMITS.promptFlag)
    if (!parsed) {
      return null
    }
    promptFlag = parsed
  }
  let hookPreset: CustomCliHookPreset | undefined
  if (raw.hookPreset !== undefined) {
    const matched = CUSTOM_CLI_HOOK_PRESETS.find((preset) => preset === raw.hookPreset)
    if (!matched) {
      return null
    }
    hookPreset = matched
  }
  let iconUrl: string | undefined
  if (raw.iconUrl !== undefined) {
    if (typeof raw.iconUrl !== 'string') {
      return null
    }
    const trimmed = raw.iconUrl.trim()
    if (!isValidCustomCliIconUrl(trimmed)) {
      return null
    }
    iconUrl = trimmed
  }
  if (raw.iconMonochrome !== undefined && typeof raw.iconMonochrome !== 'boolean') {
    return null
  }
  return {
    id,
    name,
    command,
    args,
    ...(detectCmd ? { detectCmd } : {}),
    ...(expectedProcess ? { expectedProcess } : {}),
    ...(env && Object.keys(env).length > 0 ? { env } : {}),
    ...(promptInjectionMode && promptInjectionMode !== 'stdin-after-start'
      ? { promptInjectionMode }
      : {}),
    ...(promptInjectionMode === 'flag-prompt' && promptFlag ? { promptFlag } : {}),
    ...(hookPreset && hookPreset !== 'none' ? { hookPreset } : {}),
    ...(iconUrl ? { iconUrl } : {}),
    ...(iconUrl && raw.iconMonochrome ? { iconMonochrome: true } : {})
  }
}

/** Strips invalid, reserved, or duplicate entries so host settings remain safe across upgrades. */
export function normalizeCustomCliAgents(raw: unknown): CustomCliAgentConfig[] {
  if (!Array.isArray(raw)) {
    return []
  }
  const seen = new Set<string>()
  const normalized: CustomCliAgentConfig[] = []
  for (const item of raw) {
    if (normalized.length >= MAX_CUSTOM_CLI_AGENTS) {
      break
    }
    const entry = parseCustomCliAgentConfig(item)
    if (!entry || seen.has(entry.id)) {
      continue
    }
    seen.add(entry.id)
    normalized.push(entry)
  }
  return normalized
}

export function customCliDetectCommand(config: CustomCliAgentConfig): string {
  return (config.detectCmd?.trim() || config.command.trim()).trim()
}

export function customCliExpectedProcess(config: CustomCliAgentConfig): string {
  const raw = config.expectedProcess?.trim() || customCliDetectCommand(config)
  const basename = raw.split(/[\\/]/).pop() ?? raw
  return basename.toLowerCase().replace(PROCESS_EXT_RE, '')
}

export type CustomCliStartupPlan = {
  agent: string
  launchCommand: string
  expectedProcess: string
  env?: Record<string, string>
  launchConfig: SleepingAgentLaunchConfig
  pasteDraftAfterLaunch: string | null
  submitPastedPrompt: boolean
}

export function buildCustomCliStartupPlan(
  config: CustomCliAgentConfig,
  options: {
    platform: NodeJS.Platform
    shell?: AgentStartupShell
    extraArgs?: readonly string[]
    prompt?: string
    promptDelivery?: 'auto-submit' | 'draft' | 'submit-after-ready'
  }
): CustomCliStartupPlan {
  const shell = resolveStartupShell(options.platform, options.shell)
  const trimmedPrompt = options.prompt?.trim() ?? ''
  const hasPrompt = trimmedPrompt.length > 0
  const mode: CustomCliPromptInjectionMode = config.promptInjectionMode ?? 'stdin-after-start'
  const delivery = options.promptDelivery ?? 'auto-submit'
  const argvTokens: string[] = [config.command, ...config.args, ...(options.extraArgs ?? [])]
  let pasteDraftAfterLaunch: string | null = null
  let submitPastedPrompt = false

  const inlinePromptSupported = !(shell === 'cmd' && /[\r\n]/.test(trimmedPrompt))
  if (hasPrompt) {
    if (mode === 'argv' && delivery !== 'draft' && inlinePromptSupported) {
      argvTokens.push(trimmedPrompt)
    } else if (mode === 'flag-prompt' && delivery !== 'draft' && inlinePromptSupported) {
      argvTokens.push(config.promptFlag?.trim() || '-p', trimmedPrompt)
    } else {
      pasteDraftAfterLaunch = trimmedPrompt
      submitPastedPrompt =
        delivery === 'submit-after-ready' || (!inlinePromptSupported && delivery === 'auto-submit')
    }
  }

  const rawCommand = argvTokens[0] ?? ''
  const commandHead = SAFE_UNQUOTED_CMD_RE[shell].test(rawCommand)
    ? rawCommand
    : shell === 'powershell'
      ? `& ${quoteStartupArg(rawCommand, shell)}`
      : quoteStartupArg(rawCommand, shell)
  const quotedArgs = argvTokens.slice(1).map((token) => quoteStartupArg(token, shell))
  const launchCommand = [commandHead, ...quotedArgs].join(' ')
  const expectedProcess = customCliExpectedProcess(config)
  const effectiveEnv: Record<string, string> = {
    ...config.env,
    ...(config.hookPreset && config.hookPreset !== 'none'
      ? { ORCA_CUSTOM_CLI_AGENT_ID: config.id }
      : {})
  }
  const hasEnv = Object.keys(effectiveEnv).length > 0
  const launchConfig = buildSleepingAgentLaunchConfig({
    agentCommand: config.command,
    agentArgs: quotedArgs.join(' '),
    agentEnv: config.env ?? {}
  })

  return {
    agent: config.id,
    launchCommand,
    expectedProcess,
    ...(hasEnv ? { env: effectiveEnv } : {}),
    launchConfig,
    pasteDraftAfterLaunch,
    submitPastedPrompt
  }
}
