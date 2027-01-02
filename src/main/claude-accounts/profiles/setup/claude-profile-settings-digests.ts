import { CLAUDE_AUTH_ENV_VARS, isAuthLikeCustomHeaders } from '../../runtime-auth/environment'
import type { ClaudeProfileRead } from '../claude-profile-paths'
import {
  ENTRY_DIGESTS,
  PENDING_DIGEST,
  RULE_LISTS,
  digestValue,
  isEntrySetting
} from './claude-profile-setting-entries'
import { isPlainRecord } from '#shared/validation/plain-record'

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

function unionEntryDigests(
  key: string,
  current: Record<string, unknown> | undefined,
  incoming: Record<string, unknown> | undefined
): Record<string, unknown> | undefined {
  if (!current && !incoming) {
    return undefined
  }
  const merged: Record<string, unknown> = current ? { ...current } : {}
  for (const [name, value] of Object.entries(incoming ?? {})) {
    if (key === 'permissions' && RULE_LISTS.has(name)) {
      const prev = Array.isArray(merged[name]) ? merged[name] : []
      if (Array.isArray(value)) {
        merged[name] = [...new Set([...prev, ...value])]
      } else if (!Object.hasOwn(merged, name)) {
        merged[name] = value
      }
    } else if (!Object.hasOwn(merged, name)) {
      merged[name] = value
    }
  }
  return merged
}

/**
 * The last record with every key about to change marked pending, written before settings.json:
 * an interruption between the two writes then makes the next sync apply those keys again from
 * whichever folder it shares, instead of trusting digests the profile no longer matches.
 */
export function pendingSyncRecord(
  digests: Record<string, string>,
  lastSync: ClaudeProfileRead<Record<string, unknown>>,
  legacy: LegacyDigests,
  entryDigests: Record<string, unknown> = {}
): Record<string, unknown> | null {
  if (lastSync.kind !== 'present') {
    return null
  }
  const last = lastSync.value
  const pending = { ...last }
  const existingAll = isPlainRecord(last[ENTRY_DIGESTS]) ? last[ENTRY_DIGESTS] : undefined
  const incomingAll = isPlainRecord(entryDigests[ENTRY_DIGESTS])
    ? entryDigests[ENTRY_DIGESTS]
    : undefined
  const nextEntryDigests: Record<string, unknown> = existingAll ? { ...existingAll } : {}
  let entryDigestsChanged = false
  let changed = false
  for (const key of new Set([...Object.keys(digests), ...Object.keys(last)])) {
    // A tracked statusLine follows its own record, not the shared-key digests.
    if ((key === 'statusLine' || key === ENTRY_DIGESTS) && isPlainRecord(last[key])) {
      continue
    }
    const alreadyPending = last[key] === PENDING_DIGEST
    const becomesPending = !alreadyPending && !isSyncedKey(key, last, digests, legacy)
    if (becomesPending) {
      pending[key] = PENDING_DIGEST
      changed = true
    }
    if ((alreadyPending || becomesPending) && isEntrySetting(key)) {
      const prevMap = isPlainRecord(existingAll?.[key]) ? existingAll[key] : undefined
      const known = prevMap !== undefined || !Object.hasOwn(last, key)
      const incMap = isPlainRecord(incomingAll?.[key]) ? incomingAll[key] : undefined
      const merged = known ? unionEntryDigests(key, prevMap, incMap) : undefined
      if (known && merged && JSON.stringify(merged) !== JSON.stringify(prevMap)) {
        nextEntryDigests[key] = merged
        entryDigestsChanged = true
        changed = true
      }
    }
  }
  if (entryDigestsChanged) {
    pending[ENTRY_DIGESTS] = nextEntryDigests
  }
  return changed ? pending : null
}

/** Record of what a single `syncClaudeProfileSettings` call actually wrote, for safe rollback. */
export type ClaudeProfileSettingsWrite = {
  /** Parsed object immediately before this attempt wrote `settings.json`, or null if absent/unparsed. */
  before: Record<string, unknown> | null
  after?: Record<string, unknown>
  afterBytes?: Buffer
  wroteSync?: boolean
}
