import * as z from 'zod'
import {
  AGENT_CHAT_PERMISSION_MODES,
  type AgentChatPermissionMode
} from '../agent-launch/permissions/agent-chat-permission-mode'
import { withoutPastedWindowsPathWrapping } from '../file-access/typed-wsl-host-path'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { foldLatinAccents } from '../text/latin-accent-folding'
import { isValidCustomAcpHttpsUrl, isValidCustomAcpIconUrl } from './custom-acp-agent-icon'
import { isReservedCustomAcpAgentId, isValidCustomAcpAgentId } from './custom-acp-agent-id'
import { splitKnownKeys } from '../validation/settings-object-guards'

export { isReservedCustomAcpAgentId, isValidCustomAcpAgentId }

export const CUSTOM_ACP_AGENT_LIMIT = 32

const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/

const singleLine = (max: number) =>
  z
    .string()
    .max(max)
    .refine((value) => !value.includes('\0') && !/[\r\n]/.test(value), 'must be one line')

const permissionModeValue = singleLine(128)
  .transform((value) => value.trim())
  .refine((value) => value.length > 0, 'must not be empty')

const customAcpAgentPermissionModesSchema = lazyZodSchema(() =>
  z
    .object({
      ask: permissionModeValue,
      'accept-edits': permissionModeValue.optional(),
      auto: permissionModeValue.optional(),
      'full-access': permissionModeValue.optional()
    })
    .strict()
)

export type CustomAcpAgentPermissionModes = z.output<typeof customAcpAgentPermissionModesSchema>

const httpsUrl = () => z.string().refine(isValidCustomAcpHttpsUrl, 'must be an https URL')

const iconUrl = () =>
  z.string().refine(isValidCustomAcpIconUrl, 'must be an https URL or SVG data URL')

const customAcpAgentRegistrySchema = lazyZodSchema(() =>
  z
    .object({
      id: singleLine(128).refine((value) => value.trim().length > 0, 'Registry id is required'),
      version: singleLine(64).refine((value) => value.trim().length > 0, 'Version is required'),
      distribution: z.enum(['binary', 'npx', 'uvx']),
      icon: httpsUrl().optional()
    })
    .strict()
)

export const customAcpAgentConfigSchema = lazyZodSchema(() =>
  z
    .object({
      id: z.string().refine(isValidCustomAcpAgentId, 'Invalid custom ACP agent id'),
      name: singleLine(80)
        .transform((value) => value.trim())
        .refine((value) => value.length > 0, 'Name is required'),
      // Spawned without a shell, so pasted "Copy as path" quotes would be part of the file name.
      command: singleLine(1024)
        .transform((value) => withoutPastedWindowsPathWrapping(value).trim())
        .refine((value) => value.length > 0, 'Command is required'),
      args: z.array(singleLine(4096)).max(64).default([]),
      env: z
        .record(
          z
            .string()
            .regex(ENV_KEY_PATTERN, 'Invalid environment variable name')
            .refine((key) => !FORBIDDEN_ENV_KEYS.has(key), 'Unsupported environment variable name'),
          singleLine(4096)
        )
        .optional(),
      fullAccessArgs: z.array(singleLine(4096)).max(32).optional(),
      permissionModes: customAcpAgentPermissionModesSchema.optional(),
      loginCommand: z.array(singleLine(1024)).max(32).optional(),
      iconUrl: iconUrl().optional(),
      iconMonochrome: z.boolean().optional(),
      registry: customAcpAgentRegistrySchema.optional()
    })
    .strict()
)

export type CustomAcpAgentConfig = z.output<typeof customAcpAgentConfigSchema>

export type CustomAcpAgentsSettings = {
  /** User-defined ACP connectors run directly in native chat on this host. */
  customAcpAgents?: CustomAcpAgentConfig[]
}

function cleanOptionalRecord(
  record: Readonly<Record<string, string>> | undefined
): Record<string, string> | undefined {
  if (!record) {
    return undefined
  }
  const entries = Object.entries(record).filter(
    ([key]) => ENV_KEY_PATTERN.test(key) && !FORBIDDEN_ENV_KEYS.has(key)
  )
  return entries.length > 0 ? Object.fromEntries(entries) : undefined
}

function cleanOptionalList(values: readonly string[] | undefined): string[] | undefined {
  if (!values || values.length === 0) {
    return undefined
  }
  return [...values]
}

function canonicalizeCustomAcpAgent(config: CustomAcpAgentConfig): CustomAcpAgentConfig {
  const env = cleanOptionalRecord(config.env)
  const fullAccessArgs = cleanOptionalList(config.fullAccessArgs)
  const loginCommand = cleanOptionalList(config.loginCommand)
  const permissionModes = config.permissionModes
    ? {
        ask: config.permissionModes.ask,
        ...(config.permissionModes['accept-edits']
          ? { 'accept-edits': config.permissionModes['accept-edits'] }
          : {}),
        ...(config.permissionModes.auto ? { auto: config.permissionModes.auto } : {}),
        ...(config.permissionModes['full-access']
          ? { 'full-access': config.permissionModes['full-access'] }
          : {})
      }
    : undefined
  return {
    id: config.id,
    name: config.name,
    command: config.command,
    args: [...config.args],
    ...(env ? { env } : {}),
    ...(fullAccessArgs ? { fullAccessArgs } : {}),
    ...(permissionModes ? { permissionModes } : {}),
    ...(loginCommand ? { loginCommand } : {}),
    ...(config.iconUrl ? { iconUrl: config.iconUrl } : {}),
    ...(config.iconUrl && config.iconMonochrome ? { iconMonochrome: true } : {}),
    ...(config.registry ? { registry: config.registry } : {})
  }
}

export const customAcpAgentNestedShapes = () => ({
  permissionModes: customAcpAgentPermissionModesSchema.shape,
  registry: customAcpAgentRegistrySchema.shape
})

/** Keeps valid, unique custom ACP agents up to the limit; invalid rows drop individually. */
export function normalizeCustomAcpAgents(value: unknown, keep = true): CustomAcpAgentConfig[] {
  if (!Array.isArray(value)) {
    return []
  }
  const seen = new Set<string>()
  const result: CustomAcpAgentConfig[] = []
  const nested = customAcpAgentNestedShapes()
  for (const item of value) {
    if (result.length >= CUSTOM_ACP_AGENT_LIMIT) {
      break
    }
    const split = splitKnownKeys(item, customAcpAgentConfigSchema.shape, nested)
    const parsed = split ? customAcpAgentConfigSchema.safeParse(split.known) : null
    if (!parsed?.success || seen.has(parsed.data.id)) {
      continue
    }
    seen.add(parsed.data.id)
    const c = canonicalizeCustomAcpAgent(parsed.data)
    const ne = split!.nestedExtras
    if (!keep) {
      result.push(c)
      continue
    }
    result.push({
      ...split!.extras,
      ...c,
      ...(c.permissionModes
        ? { permissionModes: { ...ne.permissionModes, ...c.permissionModes } }
        : {}),
      ...(c.registry ? { registry: { ...ne.registry, ...c.registry } } : {})
    })
  }
  return result
}

export const customAcpAgentsSchema = lazyZodSchema(() =>
  z
    .array(customAcpAgentConfigSchema)
    .max(CUSTOM_ACP_AGENT_LIMIT)
    .transform((v) => normalizeCustomAcpAgents(v, false))
)

/** Permission modes offered for a custom ACP agent: declared mode map, or Orca-enforced Ask / Full access. */
export function customAcpAgentPermissionModes(
  config: Pick<CustomAcpAgentConfig, 'permissionModes'>
): readonly AgentChatPermissionMode[] {
  const declared = config.permissionModes
  if (!declared) {
    return ['ask', 'full-access']
  }
  return AGENT_CHAT_PERMISSION_MODES.filter((mode) => declared[mode] !== undefined)
}

/** Derives a clean slug id matching `isStructuredAgentId` without shadowing built-in agents. */
export function customAcpAgentIdFromName(name: string, existingIds?: Iterable<string>): string {
  const taken = new Set(existingIds ?? [])
  // Accented Latin letters fold to ASCII first, or the filter below would cut them out of the id.
  const rawSlug = foldLatinAccents(name.trim())
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  const slug = !rawSlug ? 'acp-agent' : /^[a-z]/.test(rawSlug) ? rawSlug : `acp-${rawSlug}`
  const base = isReservedCustomAcpAgentId(slug) ? `${slug.slice(0, 44)}-acp` : slug
  if (!taken.has(base) && isValidCustomAcpAgentId(base)) {
    return base
  }
  for (let suffix = 2; suffix < 1000; suffix += 1) {
    const candidate = `${base.slice(0, 56)}-${suffix}`
    if (!taken.has(candidate) && isValidCustomAcpAgentId(candidate)) {
      return candidate
    }
  }
  return `acp-agent-${Date.now().toString(36)}`
}

/** Splits a shell-style argument string (supporting single/double quotes and backslash escapes).
 *  On a Windows host an unquoted backslash separates path parts and escapes only a double quote. */
export function parseCustomAcpArgsText(input: string, platform: NodeJS.Platform): string[] {
  const args: string[] = []
  let current = ''
  let quote: "'" | '"' | null = null
  let hasToken = false
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]
    if (quote === "'") {
      if (ch === "'") {
        quote = null
      } else {
        current += ch
      }
      continue
    }
    if (quote === '"') {
      if (ch === '"') {
        quote = null
      } else if (ch === '\\' && i + 1 < input.length && /["\\$`]/.test(input[i + 1])) {
        i += 1
        current += input[i]
      } else {
        current += ch
      }
      continue
    }
    if (/\s/.test(ch)) {
      if (hasToken) {
        args.push(current)
        current = ''
        hasToken = false
      }
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      hasToken = true
      continue
    }
    if (ch === '\\' && i + 1 < input.length && (platform !== 'win32' || input[i + 1] === '"')) {
      i += 1
      current += input[i]
      hasToken = true
      continue
    }
    current += ch
    hasToken = true
  }
  if (hasToken) {
    args.push(current)
  }
  return args
}

export function formatCustomAcpArgsText(args: readonly string[]): string {
  return args
    .map((arg) => {
      if (arg === '') {
        return '""'
      }
      if (/[\s"'\\]/.test(arg)) {
        return `"${arg.replace(/([\\"])/g, '\\$1')}"`
      }
      return arg
    })
    .join(' ')
}

const FORBIDDEN_ENV_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

/** A value pasted from a .env file comes in quotes; the Arguments field reads quotes as syntax. */
function unquoteCustomAcpEnvValue(value: string): string {
  const text = value.trim()
  const quote = text[0]
  if (text.length < 2 || (quote !== '"' && quote !== "'") || !text.endsWith(quote)) {
    return value
  }
  const inner = text.slice(1, -1)
  const literal = inner.trim()
  const other = quote === '"' ? "'" : '"'
  // Inner quotes of the other kind are literal, so the formatter can write any quoted value.
  const holdsQuotedValue = literal.startsWith(other) && literal.endsWith(other)
  return !inner.includes(quote) || holdsQuotedValue ? inner : value
}

export function parseCustomAcpEnvText(input: string): {
  env: Record<string, string>
  invalidLines: string[]
} {
  const env: Record<string, string> = {}
  const invalidLines: string[] = []
  for (const rawLine of input.split(/\r?\n/)) {
    const trimmedStart = rawLine.trimStart()
    if (!trimmedStart || trimmedStart.startsWith('#')) {
      continue
    }
    const eq = trimmedStart.indexOf('=')
    if (eq <= 0) {
      invalidLines.push(trimmedStart.trim())
      continue
    }
    const key = trimmedStart.slice(0, eq).trim()
    const value = trimmedStart.slice(eq + 1)
    if (!ENV_KEY_PATTERN.test(key) || FORBIDDEN_ENV_KEYS.has(key)) {
      invalidLines.push(trimmedStart.trim())
      continue
    }
    env[key] = unquoteCustomAcpEnvValue(value)
  }
  return { env, invalidLines }
}

export function resolveCustomAcpAgentSelector(
  entries: readonly CustomAcpAgentConfig[],
  selector: string
): { ok: true; entry: CustomAcpAgentConfig } | { ok: false; error: string; ambiguous?: true } {
  const trimmed = selector.trim()
  const exact = entries.filter((entry) => entry.id === trimmed)
  const matches =
    exact.length > 0
      ? exact
      : entries.filter((entry) => entry.name.trim().toLowerCase() === trimmed.toLowerCase())
  const [first] = matches
  if (!first) {
    return {
      ok: false,
      error: `Unknown custom ACP agent "${trimmed}" on this host (and not a built-in agent id). Pass a built-in agent id or configure a custom ACP agent in Settings → Agents.`
    }
  }
  if (matches.length > 1) {
    return {
      ok: false,
      ambiguous: true,
      error: `Custom ACP agent name "${trimmed}" is ambiguous. Pass one of these ids: ${matches
        .map((entry) => entry.id)
        .join(', ')}.`
    }
  }
  return { ok: true, entry: first }
}

export function formatCustomAcpEnvText(env: Readonly<Record<string, string>> | undefined): string {
  if (!env) {
    return ''
  }
  return Object.entries(env)
    .map(([key, value]) => {
      if (unquoteCustomAcpEnvValue(value) === value) {
        return `${key}=${value}`
      }
      // A value with quotes of its own goes inside the other kind, so it reads back unchanged.
      const wrap = value.trim().startsWith('"') ? "'" : '"'
      return `${key}=${wrap}${value}${wrap}`
    })
    .join('\n')
}
