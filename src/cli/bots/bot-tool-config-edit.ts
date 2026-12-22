import * as z from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import {
  BOT_TOOL_ENV_NAME_PATTERN,
  BOT_TOOL_HEADER_NAME_PATTERN,
  type BotToolDetails,
  type BotToolInput,
  type BotToolSecretInput
} from '../../shared/bot-tools'
import { RuntimeClientError } from '../runtime/connection/types'

const ConfigEdit = lazyZodSchema(() => {
  const value = z.string().min(1).max(4096).nullable()
  return z.union([
    z.strictObject({ headers: z.record(z.string().regex(BOT_TOOL_HEADER_NAME_PATTERN), value) }),
    z.strictObject({ env: z.record(z.string().regex(BOT_TOOL_ENV_NAME_PATTERN), value) })
  ])
})

const invalidConfig = (message: string) => new RuntimeClientError('invalid_argument', message)

export function parseBotToolConfigEdit(text: string): z.infer<typeof ConfigEdit> {
  let input: unknown
  try {
    input = JSON.parse(text)
  } catch {
    throw invalidConfig('Tool config must be valid JSON.')
  }
  const parsed = ConfigEdit.safeParse(input)
  if (!parsed.success) {
    throw invalidConfig(
      'Provide a headers or env object with valid names and non-empty strings or null.'
    )
  }
  return parsed.data
}

export function applyBotToolConfigEdit(
  server: BotToolDetails['server'],
  edit: z.infer<typeof ConfigEdit>,
  platform: NodeJS.Platform
): BotToolInput {
  const remote = 'url' in server
  const editingHeaders = 'headers' in edit
  if (remote !== editingHeaders) {
    throw invalidConfig('Use headers for URL tools and env for command tools.')
  }
  if (remote && server.credentialUnreadable) {
    throw invalidConfig(
      'The bot’s saved tool credentials are unreadable. Re-enter the tool’s values in the Orca app.'
    )
  }
  const keyOf = (key: string) => (remote || platform === 'win32' ? key.toLowerCase() : key)
  const edits = Object.entries(editingHeaders ? edit.headers : edit.env)
  const pending = new Map(edits.map(([key, value]) => [keyOf(key), { key, value }]))
  if (pending.size !== edits.length) {
    throw invalidConfig('Each header or environment name must be unique.')
  }
  if (pending.size === 0) {
    throw invalidConfig('Provide at least one header or environment variable to update.')
  }
  const saved = remote ? server.headers : server.env
  const configuredKeys = new Set(
    saved.filter(({ configured }) => configured).map(({ key }) => keyOf(key))
  )
  if (
    [...pending.values()].every(
      ({ key, value }) => value === null && !configuredKeys.has(keyOf(key))
    )
  ) {
    throw invalidConfig('The edit would not change the tool.')
  }
  const rows: BotToolSecretInput[] = []
  for (const { key, configured } of saved) {
    const change = pending.get(keyOf(key))
    if (change) {
      if (change.value !== null) {
        rows.push({ key, value: change.value })
      }
    } else if (configured) {
      rows.push({ key, keep: true })
    }
  }
  const existing = new Set(saved.map(({ key }) => keyOf(key)))
  for (const [lookup, { key, value }] of pending) {
    if (!existing.has(lookup) && value !== null) {
      rows.push({ key, value })
    }
  }
  return remote ? { ...server, headers: rows } : { ...server, env: rows }
}
