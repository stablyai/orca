import { createHash } from 'node:crypto'
import { CLAUDE_AUTH_ENV_VARS, isAuthLikeCustomHeaders } from '../../runtime-auth/environment'
import type { ClaudeProfileRead } from '../claude-profile-paths'

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function digestValue(entry: unknown): string {
  return createHash('sha256').update(JSON.stringify(entry)).digest('hex')
}

// Digests, not values, so proxy keys in settings are not stored a second time.
export function digestSettings(value: Record<string, unknown>): Record<string, string> {
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, digestValue(entry)]))
}

// Earlier records hashed either the entire environment or only removed sign-in values.
export function legacyEnvDigests(env: unknown): string[] {
  if (!isPlainRecord(env)) {
    return []
  }
  const authKeys: readonly string[] = CLAUDE_AUTH_ENV_VARS
  const filtered = Object.entries(env).filter(([name, value]) => {
    const key = name.toUpperCase()
    return (
      !authKeys.includes(key) &&
      !(
        key === 'ANTHROPIC_CUSTOM_HEADERS' &&
        typeof value === 'string' &&
        isAuthLikeCustomHeaders(value)
      )
    )
  })
  const raw = digestValue(env)
  return filtered.length ? [raw, digestValue(Object.fromEntries(filtered))] : [raw]
}

export type LegacyDigests = { env: string[]; mcpServers?: string }

export function isSyncedKey(
  key: string,
  last: Record<string, unknown>,
  digests: Record<string, string>,
  legacy: LegacyDigests
): boolean {
  return (
    last[key] === digests[key] ||
    (key === 'env' && typeof last[key] === 'string' && legacy.env.includes(last[key])) ||
    (key === 'mcpServers' && legacy.mcpServers !== undefined && last[key] === legacy.mcpServers)
  )
}

/**
 * The last record with every key about to change marked pending, written before settings.json:
 * an interruption between the two writes then makes the next sync apply those keys again from
 * whichever folder it shares, instead of trusting digests the profile no longer matches.
 */
export function pendingSyncRecord(
  digests: Record<string, string>,
  lastSync: ClaudeProfileRead<Record<string, unknown>>,
  legacy: LegacyDigests
): Record<string, unknown> | null {
  if (lastSync.kind !== 'present') {
    return null
  }
  const last = lastSync.value
  const pending = { ...last }
  let changed = false
  for (const key of new Set([...Object.keys(digests), ...Object.keys(last)])) {
    // A tracked statusLine follows its own record, not the shared-key digests.
    if (key === 'statusLine' && isPlainRecord(last[key])) {
      continue
    }
    if (!isSyncedKey(key, last, digests, legacy) && last[key] !== PENDING_DIGEST) {
      pending[key] = PENDING_DIGEST
      changed = true
    }
  }
  return changed ? pending : null
}

const PENDING_DIGEST = 'pending'

/** Record of what a single `syncClaudeProfileSettings` call actually wrote, for safe rollback. */
export type ClaudeProfileSettingsWrite = {
  /** Parsed object immediately before this attempt wrote `settings.json`, or null if absent/unparsed. */
  before: Record<string, unknown> | null
  after?: Record<string, unknown>
  afterBytes?: Buffer
  wroteSync?: boolean
}
