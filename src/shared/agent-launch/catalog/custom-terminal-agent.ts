import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { createNonSecureContextUuid } from '../../identifiers/non-secure-context-uuid'
import { structuredAgentCommandPlan } from '../startup/tui-agent-launch-command-override'

export const CUSTOM_TERMINAL_AGENT_ID_PREFIX = 'custom-terminal:' as const
export const CUSTOM_TERMINAL_AGENT_ID_PATTERN = /^custom-terminal:[A-Za-z0-9_-]{1,64}$/
export const CUSTOM_TERMINAL_AGENT_MAX_COUNT = 50
export const CUSTOM_TERMINAL_AGENT_MAX_ENV = 32
export const CUSTOM_TERMINAL_PROMPT_MODES = ['argv', 'flag-prompt-interactive'] as const
export type CustomTerminalPromptMode = (typeof CUSTOM_TERMINAL_PROMPT_MODES)[number]

export type CustomTerminalAgent = {
  id: string
  label: string
  command: string
  args?: string
  env?: Record<string, string>
  promptInjectionMode: CustomTerminalPromptMode
}

export type CustomTerminalAgentUpsert = Omit<CustomTerminalAgent, 'env'> & {
  // Merge patch: string sets/replaces, null deletes, omitted keys stay; omitted env leaves env untouched.
  env?: Record<string, string | null>
}

export type CustomTerminalAgentSummary = Omit<CustomTerminalAgent, 'env'> & {
  envNames: string[]
}

export const CustomTerminalAgentIdSchema = lazyZodSchema(() =>
  z.string().regex(CUSTOM_TERMINAL_AGENT_ID_PATTERN)
)

export function isCustomTerminalPromptMode(value: unknown): value is CustomTerminalPromptMode {
  return value === 'argv' || value === 'flag-prompt-interactive'
}

const ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/
const RESERVED_ENV_PREFIX = /^ORCA_/i
const INVALID_LABEL_COMMAND_MESSAGE =
  'Custom terminal agent name and single-program command are required. Put flags in Arguments and variables in Environment.'
const INVALID_SINGLE_COMMAND_MESSAGE =
  'Command must be one program path or name. Move flags to Arguments and variables to Environment.'

export function isCustomTerminalAgentId(value: unknown): value is string {
  return typeof value === 'string' && CUSTOM_TERMINAL_AGENT_ID_PATTERN.test(value)
}

export function resolveCustomTerminalPlatform(platform?: NodeJS.Platform): NodeJS.Platform {
  if (platform) {
    return platform
  }
  if (typeof process !== 'undefined' && process.platform) {
    return process.platform
  }
  const userAgent = typeof navigator === 'undefined' ? '' : navigator.userAgent
  if (userAgent.includes('Windows')) {
    return 'win32'
  }
  return userAgent.includes('Mac') ? 'darwin' : 'linux'
}

export function mintCustomTerminalAgentId(): string {
  return `${CUSTOM_TERMINAL_AGENT_ID_PREFIX}${createNonSecureContextUuid().replace(/-/g, '')}`
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function isValidLabel(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length >= 1 &&
    value.trim().length <= 80 &&
    !/[\0\r\n]/.test(value)
  )
}

function commandFailure(value: unknown, platform?: NodeJS.Platform): string | null {
  if (typeof value !== 'string' || /[\0\r\n]/.test(value)) {
    return INVALID_LABEL_COMMAND_MESSAGE
  }
  const trimmed = value.trim()
  if (trimmed.length < 1 || trimmed.length > 1024) {
    return INVALID_LABEL_COMMAND_MESSAGE
  }
  const plan = structuredAgentCommandPlan(trimmed, resolveCustomTerminalPlatform(platform))
  if (!plan || plan.prefixArgs.length > 0) {
    return INVALID_SINGLE_COMMAND_MESSAGE
  }
  return null
}

function normalizeArgs(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  const trimmed = value.trim()
  return trimmed && trimmed.length <= 4096 && !trimmed.includes('\0') ? trimmed : undefined
}

function isValidEnvValue(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 4096 && !value.includes('\0')
}

function normalizeEnv(
  value: unknown,
  platform?: NodeJS.Platform
): Record<string, string> | undefined {
  if (!isPlainObject(value)) {
    return undefined
  }
  const isWindows = resolveCustomTerminalPlatform(platform) === 'win32'
  const out: Record<string, string> = Object.create(null)
  for (const [key, raw] of Object.entries(value)) {
    if (
      key === '__proto__' ||
      !ENV_NAME_PATTERN.test(key) ||
      RESERVED_ENV_PREFIX.test(key) ||
      !isValidEnvValue(raw)
    ) {
      continue
    }
    if (isWindows) {
      for (const existing of Object.keys(out)) {
        if (existing.toLowerCase() === key.toLowerCase()) {
          delete out[existing]
        }
      }
    }
    out[key] = raw
  }
  return Object.keys(out).length ? out : undefined
}

function toEntry(
  raw: Record<string, unknown>,
  platform?: NodeJS.Platform
): CustomTerminalAgent | null {
  if (
    !isCustomTerminalAgentId(raw.id) ||
    !isValidLabel(raw.label) ||
    typeof raw.command !== 'string' ||
    commandFailure(raw.command, platform) !== null
  ) {
    return null
  }
  const label = raw.label.trim()
  const command = raw.command.trim()
  const args = normalizeArgs(raw.args)
  const env = normalizeEnv(raw.env, platform)
  const promptInjectionMode: CustomTerminalPromptMode = isCustomTerminalPromptMode(
    raw.promptInjectionMode
  )
    ? raw.promptInjectionMode
    : 'argv'
  return {
    id: raw.id,
    label,
    command,
    ...(args ? { args } : {}),
    ...(env ? { env } : {}),
    promptInjectionMode
  }
}

export function normalizeCustomTerminalAgents(
  value: unknown,
  platform?: NodeJS.Platform
): CustomTerminalAgent[] {
  if (!Array.isArray(value)) {
    return []
  }
  const seen = new Set<string>()
  const result: CustomTerminalAgent[] = []
  for (const item of value) {
    if (result.length >= CUSTOM_TERMINAL_AGENT_MAX_COUNT) {
      break
    }
    if (!isPlainObject(item) || typeof item.id !== 'string' || seen.has(item.id)) {
      continue
    }
    const entry = toEntry(item, platform)
    if (entry) {
      seen.add(entry.id)
      result.push(entry)
    }
  }
  return result
}

export function applyCustomTerminalAgentUpsert(
  current: readonly CustomTerminalAgent[],
  patch: CustomTerminalAgentUpsert,
  platform: NodeJS.Platform
): CustomTerminalAgent[] {
  const base = normalizeCustomTerminalAgents(current, platform)
  if (typeof patch !== 'object' || patch === null) {
    throw new Error(INVALID_LABEL_COMMAND_MESSAGE)
  }
  if (!isCustomTerminalAgentId(patch.id)) {
    throw new Error('Custom terminal agent id is invalid.')
  }
  if (!isValidLabel(patch.label)) {
    throw new Error(INVALID_LABEL_COMMAND_MESSAGE)
  }
  const commandError = commandFailure(patch.command, platform)
  if (commandError) {
    throw new Error(commandError)
  }
  if (!isCustomTerminalPromptMode(patch.promptInjectionMode)) {
    throw new Error('Unsupported prompt argument mode.')
  }
  if (
    patch.args !== undefined &&
    (typeof patch.args !== 'string' || patch.args.length > 4096 || patch.args.includes('\0'))
  ) {
    throw new Error('Arguments must be at most 4096 characters without null bytes.')
  }

  const existingIndex = base.findIndex((entry) => entry.id === patch.id)
  if (existingIndex === -1 && base.length >= CUSTOM_TERMINAL_AGENT_MAX_COUNT) {
    throw new Error('At most 50 custom terminal agents are allowed.')
  }

  const existingEnv: Record<string, string> = Object.assign(
    Object.create(null),
    base[existingIndex]?.env
  )
  const nextEnv: Record<string, string> = Object.assign(Object.create(null), existingEnv)
  if (patch.env !== undefined) {
    if (
      !isPlainObject(patch.env) ||
      Object.keys(patch.env).length > CUSTOM_TERMINAL_AGENT_MAX_ENV
    ) {
      throw new Error('Environment update must contain at most 32 variables.')
    }
    for (const [key, value] of Object.entries(patch.env)) {
      if (key === '__proto__') {
        throw new Error('Environment variable name __proto__ is not allowed.')
      }
      if (RESERVED_ENV_PREFIX.test(key)) {
        throw new Error('Environment variable names starting with ORCA_ are reserved.')
      }
      if (!ENV_NAME_PATTERN.test(key)) {
        throw new Error('Environment variable names must be valid identifiers.')
      }
      if (value !== null && !isValidEnvValue(value)) {
        throw new Error('Environment variable values must be strings of at most 4096 characters.')
      }
      if (platform === 'win32') {
        for (const existing of Object.keys(nextEnv)) {
          if (existing.toLowerCase() === key.toLowerCase()) {
            delete nextEnv[existing]
          }
        }
      }
      if (value === null) {
        delete nextEnv[key]
      } else {
        nextEnv[key] = value
      }
    }
  }

  const normalizedEnv = normalizeEnv(nextEnv, platform)
  if (normalizedEnv && Object.keys(normalizedEnv).length > CUSTOM_TERMINAL_AGENT_MAX_ENV) {
    throw new Error('At most 32 environment variables are allowed per custom terminal agent.')
  }
  const args = normalizeArgs(patch.args)
  const entry: CustomTerminalAgent = {
    id: patch.id,
    label: patch.label.trim(),
    command: patch.command.trim(),
    ...(args ? { args } : {}),
    ...(normalizedEnv ? { env: normalizedEnv } : {}),
    promptInjectionMode: patch.promptInjectionMode
  }
  if (existingIndex !== -1) {
    const next = base.slice()
    next[existingIndex] = entry
    return next
  }
  return [...base, entry]
}

export function projectCustomTerminalAgentSummaries(
  value: unknown,
  platform?: NodeJS.Platform
): CustomTerminalAgentSummary[] {
  return normalizeCustomTerminalAgents(value, platform).map((entry) => ({
    id: entry.id,
    label: entry.label,
    command: entry.command,
    ...(entry.args ? { args: entry.args } : {}),
    promptInjectionMode: entry.promptInjectionMode,
    envNames: Object.keys(entry.env ?? {}).sort()
  }))
}
