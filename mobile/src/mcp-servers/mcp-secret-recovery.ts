// Pure state and payload logic for recovering unreadable MCP server credentials on mobile.
import {
  BOT_TOOL_HEADER_NAME_PATTERN,
  type BotToolDetails,
  type BotToolInput
} from '../../../src/shared/bot-tools'
import { createNonSecureContextUuid as createUuid } from '../../../src/shared/identifiers/non-secure-context-uuid'
import { MCP_SERVER_CATALOG } from '../../../src/shared/mcp-servers/mcp-server-catalog'

export const MAX_RECOVERY_HEADERS = 64
export const MAX_RECOVERY_HEADER_VALUE_LENGTH = 4096

export type RecoveryHeader = {
  id: string
  key: string
  value: string
  prefix?: string
}

export type RecoveryHeaderError = 'invalid-name' | 'duplicate' | 'invalid-value'

function presetHeadersFor({ server }: BotToolDetails) {
  // A custom server can share a catalog name or host and use a different auth scheme.
  return 'url' in server
    ? MCP_SERVER_CATALOG.find((entry) => entry.url === server.url)?.headers
    : undefined
}

export function headerPrefixFor(details: BotToolDetails, rawKey: string): string | undefined {
  const trimmedKey = rawKey.trim()
  if (!trimmedKey) {
    return undefined
  }
  return presetHeadersFor(details)?.find(
    (header) => header.key.toLowerCase() === trimmedKey.toLowerCase()
  )?.value
}

export function applyHeaderPrefix(prefix: string | undefined, value: string): string {
  const trimmedValue = value.trim()
  return prefix && trimmedValue !== '' && !/\s/.test(trimmedValue)
    ? `${prefix}${trimmedValue}`
    : value
}

/**
 * Initial header rows when opening HTTP credential recovery: known header names if readable, else
 * any catalog preset headers, else empty (unreadable slots hide saved header names on the host).
 */
export function initialRecoveryHeaders(details: BotToolDetails): RecoveryHeader[] {
  const detailsServer = details.server
  if (!('url' in detailsServer)) {
    return []
  }
  if (detailsServer.headers.length > 0) {
    return detailsServer.headers.map((header) => {
      const prefix = headerPrefixFor(details, header.key)
      return {
        id: createUuid(),
        key: header.key,
        value: '',
        ...(prefix ? { prefix } : {})
      }
    })
  }
  return (presetHeadersFor(details) ?? []).map((header) => ({
    id: createUuid(),
    key: header.key,
    value: '',
    ...(header.value ? { prefix: header.value } : {})
  }))
}

export function recoveryHeaderError(
  headers: readonly Pick<RecoveryHeader, 'key'>[],
  editingIndex: number | null,
  rawKey: string,
  value: string,
  prefix?: string
): RecoveryHeaderError | null {
  const trimmedKey = rawKey.trim()
  if (trimmedKey && !BOT_TOOL_HEADER_NAME_PATTERN.test(trimmedKey)) {
    return 'invalid-name'
  }
  if (trimmedKey) {
    const normalized = trimmedKey.toLowerCase()
    const duplicate = headers.some(
      (header, index) => index !== editingIndex && header.key.trim().toLowerCase() === normalized
    )
    if (duplicate) {
      return 'duplicate'
    }
  }
  const resolvedValue = applyHeaderPrefix(prefix, value)
  if (/[\r\n\0]/.test(value) || resolvedValue.length > MAX_RECOVERY_HEADER_VALUE_LENGTH) {
    return 'invalid-value'
  }
  return null
}

export function canSaveRecoveryHeaders(
  headers: readonly Pick<RecoveryHeader, 'key' | 'value' | 'prefix'>[]
): boolean {
  if (headers.length === 0 || headers.length > MAX_RECOVERY_HEADERS) {
    return false
  }
  const seen = new Set<string>()
  for (const header of headers) {
    const trimmedKey = header.key.trim()
    if (!trimmedKey || !BOT_TOOL_HEADER_NAME_PATTERN.test(trimmedKey)) {
      return false
    }
    const resolvedValue = applyHeaderPrefix(header.prefix, header.value)
    if (
      !header.value ||
      /[\r\n\0]/.test(header.value) ||
      resolvedValue.length > MAX_RECOVERY_HEADER_VALUE_LENGTH
    ) {
      return false
    }
    const normalized = trimmedKey.toLowerCase()
    if (seen.has(normalized)) {
      return false
    }
    seen.add(normalized)
  }
  return true
}

export function buildRecoveredSecretConfig(
  details: BotToolDetails,
  entries: readonly (readonly [string, string])[]
): BotToolInput {
  const detailsServer = details.server
  if ('url' in detailsServer) {
    // All HTTP headers live in one sealed credential envelope; when unreadable, every header must be replaced.
    return {
      name: detailsServer.name,
      url: detailsServer.url,
      transport: 'http',
      headers: entries.map(([rawKey, value]) => ({
        key: rawKey.trim(),
        value: applyHeaderPrefix(headerPrefixFor(details, rawKey), value)
      }))
    }
  }
  const replaced = new Map(entries.map(([rawKey, value]) => [rawKey.trim(), value]))
  const kept = detailsServer.env
    .filter((entry) => !replaced.has(entry.key))
    .map((entry) => ({ key: entry.key, keep: true as const }))
  return {
    name: detailsServer.name,
    command: detailsServer.command,
    args: detailsServer.args,
    env: [...kept, ...[...replaced].map(([key, value]) => ({ key, value }))]
  }
}
