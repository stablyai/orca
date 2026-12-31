import * as z from 'zod'
import { withoutPastedWindowsPathWrapping } from '../file-access/typed-wsl-host-path'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { isTuiAgent } from './catalog/tui-agent-config'
import { configKeepsOwnClaudeLogin, CUSTOM_CLAUDE_OWN_LOGIN_ENV } from './custom-claude-own-login'
import type { RuntimeTerminalCreate } from '../terminal/runtime/runtime-terminal-create-contract'
import {
  isPosixStartupShell,
  quoteStartupArg,
  resolveStartupShell,
  type AgentStartupShell
} from './startup/tui-agent-startup-shell'
import type { SleepingAgentLaunchConfig } from '../agent-session/lifecycle/resume/sleeping-agent-launch-config'
import { foldSearchText } from '../locale-lowercase-index'
import { normalizeTypedName } from '../text/typed-name-normalization'
import { splitKnownKeys } from '../validation/settings-object-guards'

const CUSTOM_CLI_AGENT_ID_PATTERN = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/
const CUSTOM_CLI_ICON_MAX_URL_LENGTH = 65_536
const SVG_DATA_URL_PREFIX = 'data:image/svg+xml'

function isReservedCustomCliAgentId(id: string): boolean {
  return id === 'dsb' || isTuiAgent(id)
}

function isValidCustomCliAgentId(id: string): boolean {
  return CUSTOM_CLI_AGENT_ID_PATTERN.test(id) && !isReservedCustomCliAgentId(id)
}

function isValidCustomCliIconUrl(value: string): boolean {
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

/** Names the custom CLI agent a pane was opened for. */
export const CUSTOM_CLI_AGENT_ID_ENV = 'ORCA_CUSTOM_CLI_AGENT_ID'

/** Presentation only. A launch environment cannot attest an agent or authorize its hooks. */
export function customCliAgentIdFromEnv(env?: Record<string, string>): string | undefined {
  const id = env?.[CUSTOM_CLI_AGENT_ID_ENV]
  return id && isValidCustomCliAgentId(id) ? id : undefined
}

export const MAX_CUSTOM_CLI_AGENTS = 32
const MAX_CUSTOM_CLI_ARGS = 64
const MAX_CUSTOM_CLI_ENV = 64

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

const CUSTOM_CLI_ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/
const FORBIDDEN_CLI_ENV_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const PROCESS_EXT_RE = /\.(?:exe|cmd|bat|ps1)$/i
// cmd keeps % bare so %LOCALAPPDATA%\agent.exe still expands.
const SAFE_UNQUOTED_CMD_RE: Record<AgentStartupShell, RegExp> = {
  posix: /^[A-Za-z0-9_./][A-Za-z0-9_./-]*$/,
  powershell: /^(?:[A-Za-z]:[\\/])?[A-Za-z0-9_./\\][A-Za-z0-9_./\\-]*$/,
  cmd: /^[A-Za-z0-9_%./\\][A-Za-z0-9_@%+:./\\-]*$/
}

export const customCliAgentConfigSchema = lazyZodSchema(() =>
  z.strictObject({
    id: z
      .string()
      .trim()
      .refine((id) => isValidCustomCliAgentId(id), 'Invalid custom CLI agent id'),
    name: z.string().trim().min(1).max(80),
    command: z
      .string()
      .trim()
      .min(1)
      .max(1024)
      .refine((value) => !/[\0\r\n]/.test(value), 'Command cannot contain newlines')
      // The launch line quotes the command, so pasted "Copy as path" quotes would be doubled.
      .transform((value) => withoutPastedWindowsPathWrapping(value).trim()),
    args: z.array(z.string().max(4096)).max(MAX_CUSTOM_CLI_ARGS).default([]),
    detectCmd: z
      .string()
      .trim()
      .min(1)
      .max(256)
      .refine((value) => !/[\0\r\n]/.test(value), 'Detection command cannot contain newlines')
      .optional(),
    expectedProcess: z.string().trim().min(1).max(128).optional(),
    env: z
      .record(
        z
          .string()
          .regex(CUSTOM_CLI_ENV_KEY_RE, 'Invalid environment variable name')
          .refine(
            (key) => !FORBIDDEN_CLI_ENV_KEYS.has(key),
            'Unsupported environment variable name'
          ),
        z.string().max(16_384)
      )
      .refine(
        (record) => Object.keys(record).length <= MAX_CUSTOM_CLI_ENV,
        'Too many environment variables'
      )
      .optional(),
    promptInjectionMode: z.enum(CUSTOM_CLI_PROMPT_MODES).optional(),
    promptFlag: z.string().trim().min(1).max(64).optional(),
    hookPreset: z.enum(CUSTOM_CLI_HOOK_PRESETS).optional(),
    iconUrl: z
      .string()
      .trim()
      .refine((value) => isValidCustomCliIconUrl(value), 'Invalid icon URL')
      .optional(),
    iconMonochrome: z.boolean().optional()
  })
)

export const customCliAgentsSchema = lazyZodSchema(() =>
  z.array(customCliAgentConfigSchema).max(MAX_CUSTOM_CLI_AGENTS)
)

/** Strips invalid, reserved, or duplicate entries so host settings remain safe across upgrades. */
export function normalizeCustomCliAgents(raw: unknown, keep = true): CustomCliAgentConfig[] {
  if (!Array.isArray(raw)) {
    return []
  }
  const seen = new Set<string>()
  const normalized: CustomCliAgentConfig[] = []
  for (const item of raw) {
    if (normalized.length >= MAX_CUSTOM_CLI_AGENTS) {
      break
    }
    const split = splitKnownKeys(item, customCliAgentConfigSchema.shape)
    const parsed = split ? customCliAgentConfigSchema.safeParse(split.known) : null
    if (!parsed?.success) {
      continue
    }
    const entry = parsed.data
    if (isReservedCustomCliAgentId(entry.id) || seen.has(entry.id)) {
      continue
    }
    seen.add(entry.id)
    normalized.push({
      ...(keep ? split!.extras : {}),
      id: entry.id,
      name: entry.name,
      command: entry.command,
      args: entry.args,
      ...(entry.detectCmd ? { detectCmd: entry.detectCmd } : {}),
      ...(entry.expectedProcess ? { expectedProcess: entry.expectedProcess } : {}),
      ...(entry.env && Object.keys(entry.env).length > 0 ? { env: entry.env } : {}),
      ...(entry.promptInjectionMode && entry.promptInjectionMode !== 'stdin-after-start'
        ? { promptInjectionMode: entry.promptInjectionMode }
        : {}),
      ...(entry.promptInjectionMode === 'flag-prompt' && entry.promptFlag
        ? { promptFlag: entry.promptFlag }
        : {}),
      ...(entry.hookPreset && entry.hookPreset !== 'none' ? { hookPreset: entry.hookPreset } : {}),
      ...(entry.iconUrl ? { iconUrl: entry.iconUrl } : {}),
      ...(entry.iconUrl && entry.iconMonochrome ? { iconMonochrome: true } : {})
    })
  }
  return normalized
}

export type CustomCliLaunchPublicTerminal = Pick<
  RuntimeTerminalCreate,
  'handle' | 'tabId' | 'worktreeId' | 'ptyId' | 'paneKey' | 'title' | 'surface' | 'warning'
>

/** Allowlist public launch facts only; never expose launchConfig.agentEnv or host-only fields over RPC. */
export function toPublicCustomCliTerminal(
  terminal: RuntimeTerminalCreate
): CustomCliLaunchPublicTerminal {
  return {
    handle: terminal.handle,
    worktreeId: terminal.worktreeId,
    title: terminal.title,
    ...(terminal.tabId !== undefined ? { tabId: terminal.tabId } : {}),
    ...(terminal.ptyId !== undefined ? { ptyId: terminal.ptyId } : {}),
    ...(terminal.paneKey !== undefined ? { paneKey: terminal.paneKey } : {}),
    ...(terminal.surface !== undefined ? { surface: terminal.surface } : {}),
    ...(terminal.warning !== undefined ? { warning: terminal.warning } : {})
  }
}

export function resolveCustomCliAgentSelector(
  entries: readonly CustomCliAgentConfig[],
  selector: string
): { ok: true; entry: CustomCliAgentConfig } | { ok: false; error: string; ambiguous?: true } {
  const trimmed = selector.trim()
  const foldedSelector = normalizeTypedName(foldSearchText(trimmed))
  const exact = entries.filter((entry) => entry.id === trimmed)
  const matches =
    exact.length > 0
      ? exact
      : entries.filter((entry) => normalizeTypedName(foldSearchText(entry.name)) === foldedSelector)
  const [first] = matches
  if (!first) {
    return {
      ok: false,
      error: `Unknown custom CLI agent "${trimmed}" on this host (and not a built-in agent id). Pass a built-in agent id or configure a custom CLI agent in Settings → Agents.`
    }
  }
  if (matches.length > 1) {
    return {
      ok: false,
      ambiguous: true,
      error: `Custom CLI agent name "${trimmed}" is ambiguous. Pass one of these ids: ${matches
        .map((entry) => entry.id)
        .join(', ')}.`
    }
  }
  return { ok: true, entry: first }
}

export function customCliDetectCommand(config: CustomCliAgentConfig): string {
  return (config.detectCmd?.trim() || config.command.trim()).trim()
}

export function customCliExpectedProcess(config: CustomCliAgentConfig): string {
  const raw = config.expectedProcess?.trim() || customCliDetectCommand(config)
  const basename = raw.split(/[\\/]/).pop() ?? raw
  return basename.toLowerCase().replace(PROCESS_EXT_RE, '')
}

type CustomCliStartupPlan = {
  agent: string
  launchCommand: string
  expectedProcess: string
  env: Record<string, string>
  launchConfig: SleepingAgentLaunchConfig
  pasteDraftAfterLaunch: string | null
  submitPastedPrompt: boolean
}

/** A leading `~/` stays outside the quotes, where the shell that runs the line reads it as home. */
function quoteConfiguredToken(token: string, shell: AgentStartupShell): string {
  return isPosixStartupShell(shell) && token.startsWith('~/')
    ? `~/${quoteStartupArg(token.slice(2), shell)}`
    : quoteStartupArg(token, shell)
}

/** The agent as Settings has it, without the prompt a launch may add. */
export function buildCustomCliLaunchConfig(
  config: CustomCliAgentConfig,
  shell: AgentStartupShell,
  extraArgs: readonly string[] = []
): SleepingAgentLaunchConfig & { agentCommand: string } {
  const commandHead = SAFE_UNQUOTED_CMD_RE[shell].test(config.command)
    ? config.command
    : shell === 'powershell'
      ? `& ${quoteStartupArg(config.command, shell)}`
      : quoteConfiguredToken(config.command, shell)
  const args = [...config.args, ...extraArgs]
  const agentArgs = args.map((arg) => quoteConfiguredToken(arg, shell)).join(' ')
  return {
    agentCommand: agentArgs ? `${commandHead} ${agentArgs}` : commandHead,
    agentArgs,
    // The host that starts the terminal reads this agent's settings by it.
    agentEnv: {
      ...config.env,
      [CUSTOM_CLI_AGENT_ID_ENV]: config.id,
      ...(configKeepsOwnClaudeLogin({ ...config, args }) && { [CUSTOM_CLAUDE_OWN_LOGIN_ENV]: '1' })
    }
  }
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
  const promptArgs: string[] = []
  let pasteDraftAfterLaunch: string | null = null
  let submitPastedPrompt = false

  const inlinePromptSupported = !(shell === 'cmd' && /[\r\n]/.test(trimmedPrompt))
  if (hasPrompt) {
    if (mode === 'argv' && delivery !== 'draft' && inlinePromptSupported) {
      promptArgs.push(trimmedPrompt)
    } else if (mode === 'flag-prompt' && delivery !== 'draft' && inlinePromptSupported) {
      promptArgs.push(config.promptFlag?.trim() || '-p', trimmedPrompt)
    } else {
      pasteDraftAfterLaunch = trimmedPrompt
      submitPastedPrompt =
        delivery === 'submit-after-ready' || (!inlinePromptSupported && delivery === 'auto-submit')
    }
  }

  const launchConfig = buildCustomCliLaunchConfig(config, shell, options.extraArgs)
  const launchCommand = [
    launchConfig.agentCommand,
    ...promptArgs.map((arg) => quoteStartupArg(arg, shell))
  ].join(' ')

  return {
    agent: config.id,
    launchCommand,
    expectedProcess: customCliExpectedProcess(config),
    env: launchConfig.agentEnv,
    launchConfig,
    pasteDraftAfterLaunch,
    submitPastedPrompt
  }
}
