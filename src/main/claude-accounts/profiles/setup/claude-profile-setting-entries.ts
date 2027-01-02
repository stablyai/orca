import { createHash } from 'node:crypto'
import { isPlainRecord } from '#shared/validation/plain-record'
import { isStringArray } from '#shared/validation/string-array'

export function digestValue(entry: unknown): string {
  return createHash('sha256').update(JSON.stringify(entry)).digest('hex')
}

// Beside the per-key digests, which an older Orca still reads.
export const ENTRY_DIGESTS = 'entryDigests'
export const PENDING_DIGEST = 'pending'
// Claude adds single entries to these in the account's own file.
const ENTRY_SETTINGS = ['permissions', 'enabledPlugins', 'extraKnownMarketplaces']
export const RULE_LISTS = new Set(['allow', 'deny', 'ask', 'additionalDirectories'])

export function isEntrySetting(key: string): boolean {
  return ENTRY_SETTINGS.includes(key)
}

function digestEntry(key: string, name: string, entry: unknown): string | string[] {
  return key === 'permissions' && RULE_LISTS.has(name) && isStringArray(entry)
    ? entry.map(digestValue)
    : digestValue(entry)
}

/** The sync record's part with one digest per entry; empty when the default home has none. */
export function digestSettingEntries(defaults: Record<string, unknown>): Record<string, unknown> {
  const digests = ENTRY_SETTINGS.flatMap((key) => {
    const value = defaults[key]
    return isPlainRecord(value)
      ? [
          [
            key,
            Object.fromEntries(
              Object.entries(value).map(([name, entry]) => [name, digestEntry(key, name, entry)])
            )
          ]
        ]
      : []
  })
  return digests.length ? { [ENTRY_DIGESTS]: Object.fromEntries(digests) } : {}
}

// Undefined when an older Orca wrote the record, so the synced entries are unknown.
function lastEntries(
  key: string,
  record: Record<string, unknown>
): Record<string, unknown> | undefined {
  const all = record[ENTRY_DIGESTS]
  const entries = isPlainRecord(all) ? all[key] : undefined
  if (isPlainRecord(entries)) {
    return entries
  }
  return Object.hasOwn(record, key) ? undefined : {}
}

// `last` is undefined when it is unknown which rules were synced.
function mergeRules(
  name: string,
  shared: unknown,
  own: unknown,
  last: readonly unknown[] | undefined,
  pending = false
): unknown {
  const sharedRules = shared === undefined ? [] : shared
  const ownRules = own === undefined ? [] : own
  if (!isStringArray(sharedRules) || !isStringArray(ownRules)) {
    return shared
  }
  let kept: string[]
  let added = sharedRules
  if (last) {
    const synced = new Set(last)
    const current = new Set(sharedRules)
    kept = ownRules.filter((rule) => current.has(rule) || !synced.has(digestValue(rule)))
    added = pending ? sharedRules : sharedRules.filter((rule) => !synced.has(digestValue(rule)))
  } else {
    // A removed grant must not linger; a restriction must not vanish.
    kept = name === 'deny' || name === 'ask' ? ownRules : []
  }
  const rules = [...new Set([...kept, ...added])]
  return rules.length || shared !== undefined ? rules : undefined
}

/** Apply only the entries the default home changed since `record`; undefined removes the setting. */
export function mergeSettingEntries(
  key: string,
  shared: unknown,
  own: unknown,
  record: Record<string, unknown>
): unknown {
  // An account that changed nothing here follows the default home as a whole.
  if (own !== undefined && record[key] === digestValue(own)) {
    return shared
  }
  const sharedEntries = shared === undefined ? {} : shared
  const ownEntries = own === undefined ? {} : own
  if (!isPlainRecord(sharedEntries) || !isPlainRecord(ownEntries)) {
    return shared
  }
  const pending = record[key] === PENDING_DIGEST
  const last = lastEntries(key, record)
  const defaults = new Map(Object.entries(sharedEntries))
  const synced = new Map(Object.entries(last ?? {}))
  const merged = new Map(Object.entries(ownEntries))
  for (const name of new Set([...(last ? synced : merged).keys(), ...defaults.keys()])) {
    const entry = defaults.get(name)
    const before = synced.get(name)
    const now = defaults.has(name) ? digestEntry(key, name, entry) : undefined
    if (last && !pending && JSON.stringify(before) === JSON.stringify(now)) {
      continue
    }
    let value = entry
    if (key === 'permissions' && RULE_LISTS.has(name)) {
      const rules = Array.isArray(before) ? before : last && !synced.has(name) ? [] : undefined
      value = mergeRules(name, entry, merged.get(name), rules, pending)
    }
    if (value === undefined) {
      merged.delete(name)
    } else {
      merged.set(name, value)
    }
  }
  return merged.size || shared !== undefined ? Object.fromEntries(merged) : undefined
}
