import { createHash } from 'node:crypto'
import { statSync } from 'node:fs'
import { writeFileAtomically } from '../../../filesystem/atomic-file-publication'
import { readClaudeProfileObject } from '../claude-profile-paths'
import { lstatIfPresent } from './claude-profile-prompt-history'
import {
  ClaudeProfileSurfaceError,
  type ClaudeProfileSurfaceOutcome
} from '../claude-profile-report'

type SettingsObject = Record<string, unknown>
type SettingsPath = readonly string[]
type SettingsLeaf = { path: SettingsPath; value: unknown }

const RECORD_VERSION = 2

function isSettingsObject(value: unknown): value is SettingsObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// Sorted keys, so reordering ~/.claude/settings.json is not an edit.
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(',')}]`
  }
  if (isSettingsObject(value)) {
    const keys = Object.keys(value).sort()
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

// Digests, not values, so proxy keys in settings are not stored a second time.
function digest(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

function digestValue(value: unknown): string {
  return digest(canonicalJson(value))
}

// Own data properties only, so a `__proto__` key in settings.json never reaches a prototype.
function setOwn(settings: SettingsObject, key: string, value: unknown): void {
  Object.defineProperty(settings, key, {
    value,
    writable: true,
    enumerable: true,
    configurable: true
  })
}

function ownAt(settings: SettingsObject, key: string): unknown {
  return Object.hasOwn(settings, key) ? settings[key] : undefined
}

function pathKey(path: SettingsPath): string {
  return JSON.stringify(path)
}

/** Objects merge key by key; arrays and scalars are single values. */
function settingsLeaves(value: SettingsObject, prefix: SettingsPath = []): SettingsLeaf[] {
  return Object.entries(value).flatMap(([key, entry]) => {
    const path = [...prefix, key]
    return isSettingsObject(entry) && Object.keys(entry).length > 0
      ? settingsLeaves(entry, path)
      : [{ path, value: entry }]
  })
}

function readAt(settings: SettingsObject, path: SettingsPath): unknown {
  let cursor: unknown = settings
  for (const key of path) {
    if (!isSettingsObject(cursor) || !Object.hasOwn(cursor, key)) {
      return undefined
    }
    cursor = cursor[key]
  }
  return cursor
}

function writeAt(settings: SettingsObject, path: SettingsPath, value: unknown): void {
  let cursor = settings
  for (const key of path.slice(0, -1)) {
    const next = ownAt(cursor, key)
    if (isSettingsObject(next)) {
      cursor = next
    } else {
      const created: SettingsObject = {}
      setOwn(cursor, key, created)
      cursor = created
    }
  }
  const last = path.at(-1)!
  // An empty object in ~/.claude adds nothing to keys the account already has there.
  if (
    isSettingsObject(value) &&
    Object.keys(value).length === 0 &&
    isSettingsObject(ownAt(cursor, last))
  ) {
    return
  }
  // A copy: later rule merges write into it, and ~/.claude's value also feeds the sync record.
  setOwn(cursor, last, structuredClone(value))
}

function deleteAt(settings: SettingsObject, path: SettingsPath): void {
  const parent = readAt(settings, path.slice(0, -1))
  if (isSettingsObject(parent)) {
    delete parent[path.at(-1)!]
  }
}

/** Drop objects the removals emptied, unless ~/.claude still has them; each parent checked once. */
function pruneEmptied(
  settings: SettingsObject,
  removed: SettingsPath[],
  defaults: SettingsObject
): void {
  const parents = new Map<string, SettingsPath>()
  for (const path of removed) {
    for (let depth = 1; depth < path.length; depth++) {
      parents.set(pathKey(path.slice(0, depth)), path.slice(0, depth))
    }
  }
  for (const path of [...parents.values()].sort((a, b) => b.length - a.length)) {
    const child = readAt(settings, path)
    const empty = isSettingsObject(child) && Object.keys(child).length === 0
    if (empty && readAt(defaults, path) === undefined) {
      deleteAt(settings, path)
    }
  }
}

/** Policy that turns tools or modes off follows ~/.claude even when the account changed it. */
function isPolicySetting(path: SettingsPath): boolean {
  return (
    (path.length === 1 && /^(enable|disable)[A-Z]/.test(path[0])) ||
    (path.length === 2 && path[0] === 'permissions' && path[1] === 'disableBypassPermissionsMode')
  )
}

/** Rule lists keep every ~/.claude entry plus the account's own; ~/.claude removals still apply. */
function isRuleList(path: SettingsPath): boolean {
  return path.length === 2 && path[0] === 'permissions' && (path[1] === 'deny' || path[1] === 'ask')
}

function mergeRuleList(
  defaults: readonly unknown[],
  current: unknown,
  previous: ReadonlySet<string> | null
): unknown[] {
  const seen = new Set(defaults.map(digestValue))
  const merged = [...defaults]
  for (const entry of Array.isArray(current) ? current : []) {
    const key = digestValue(entry)
    // Without a list record, an entry ~/.claude dropped cannot be told apart, so it stays.
    if (!seen.has(key) && !previous?.has(key)) {
      seen.add(key)
      merged.push(entry)
    }
  }
  return merged
}

// The nested record sits beside the top-level digests every earlier build reads, so a downgraded
// build still merges by top-level key instead of letting ~/.claude win the whole file.
const NESTED_RECORD_KEY = '#nested'

/** What ~/.claude held at the last sync. */
type LastSync = {
  unchanged: (path: SettingsPath, value: unknown) => boolean
  removedPaths: SettingsPath[]
  ruleEntries: (path: SettingsPath) => ReadonlySet<string> | null
}

function topLevelDigests(defaults: SettingsObject): Record<string, string> {
  return Object.fromEntries(
    Object.entries(defaults).map(([key, entry]) => [key, digest(JSON.stringify(entry))])
  )
}

function createSettingsSyncRecord(defaults: SettingsObject): SettingsObject {
  const leaves = settingsLeaves(defaults)
  const nested = {
    version: RECORD_VERSION,
    leaves: Object.fromEntries(
      leaves.map(({ path, value }) => [pathKey(path), digestValue(value)])
    ),
    lists: Object.fromEntries(
      leaves.flatMap(({ path, value }) =>
        isRuleList(path) && Array.isArray(value) ? [[pathKey(path), value.map(digestValue)]] : []
      )
    )
  }
  const record = topLevelDigests(defaults)
  setOwn(record, NESTED_RECORD_KEY, nested)
  return record
}

function readNestedSync(record: SettingsObject, defaults: SettingsObject): LastSync | null {
  // Builds of this change before the `#nested` key wrote the nested record at the top level.
  const nested = Object.hasOwn(record, NESTED_RECORD_KEY) ? record[NESTED_RECORD_KEY] : record
  if (
    !isSettingsObject(nested) ||
    nested.version !== RECORD_VERSION ||
    !isSettingsObject(nested.leaves) ||
    !isSettingsObject(nested.lists)
  ) {
    return null
  }
  const leaves = nested.leaves
  const lists = nested.lists
  const present = new Set(settingsLeaves(defaults).map(({ path }) => pathKey(path)))
  return {
    unchanged: (path, value) => ownAt(leaves, pathKey(path)) === digestValue(value),
    // A recorded empty object that gained keys is still there, so not removed.
    removedPaths: Object.keys(leaves)
      .filter((key) => !present.has(key))
      .flatMap((key) => {
        const path: unknown = JSON.parse(key)
        const parts = Array.isArray(path) ? path.map(String) : []
        return parts.length > 0 && readAt(defaults, parts) === undefined ? [parts] : []
      }),
    ruleEntries: (path) => {
      const entries = ownAt(lists, pathKey(path))
      return Array.isArray(entries) ? new Set(entries.map(String)) : null
    }
  }
}

/** A record with only top-level digests: each changed top-level key is replaced whole, as before. */
function mergeTopLevel(
  defaults: SettingsObject,
  current: SettingsObject,
  record: SettingsObject
): SettingsObject {
  const digests = topLevelDigests(defaults)
  const settings = structuredClone(current)
  for (const key of new Set([...Object.keys(digests), ...Object.keys(record)])) {
    if (key === NESTED_RECORD_KEY || ownAt(record, key) === ownAt(digests, key)) {
      continue
    }
    if (Object.hasOwn(defaults, key)) {
      setOwn(settings, key, structuredClone(defaults[key]))
    } else {
      delete settings[key]
    }
  }
  return settings
}

/** Three-way merge per nested key: ~/.claude edits win, everything else keeps the account's copy. */
export function mergeClaudeProfileSettings(
  defaults: SettingsObject,
  current: SettingsObject,
  record: SettingsObject
): SettingsObject {
  const last = readNestedSync(record, defaults)
  if (!last) {
    const settings = mergeTopLevel(defaults, current, record)
    // Rules come from the account's copy, which a replaced `permissions` group no longer holds.
    applySettingsPolicy(defaults, settings, current, () => null)
    return settings
  }
  const settings = structuredClone(current)
  for (const path of last.removedPaths) {
    if (isRuleList(path)) {
      const kept = mergeRuleList([], readAt(settings, path), last.ruleEntries(path))
      if (kept.length > 0) {
        writeAt(settings, path, kept)
        continue
      }
    }
    deleteAt(settings, path)
  }
  pruneEmptied(settings, last.removedPaths, defaults)
  for (const { path, value } of settingsLeaves(defaults)) {
    const policy = isPolicySetting(path) || (isRuleList(path) && Array.isArray(value))
    if (!policy && !last.unchanged(path, value)) {
      writeAt(settings, path, value)
    }
  }
  applySettingsPolicy(defaults, settings, settings, last.ruleEntries)
  return settings
}

/** Policy keys take the ~/.claude value; rule lists keep every ~/.claude entry. */
function applySettingsPolicy(
  defaults: SettingsObject,
  settings: SettingsObject,
  accountRules: SettingsObject,
  ruleEntries: LastSync['ruleEntries']
): void {
  for (const { path, value } of settingsLeaves(defaults)) {
    if (isRuleList(path) && Array.isArray(value)) {
      writeAt(settings, path, mergeRuleList(value, readAt(accountRules, path), ruleEntries(path)))
    } else if (isPolicySetting(path)) {
      writeAt(settings, path, value)
    }
  }
}

/**
 * Apply what the default home changed since the last sync, and keep the rest of the profile
 * copy so settings Claude saves there itself, like `/model`, survive the next launch.
 */
export function syncClaudeProfileSettings(
  source: string,
  target: string,
  record: string
): ClaudeProfileSurfaceOutcome {
  if (lstatIfPresent(target)?.isSymbolicLink()) {
    return 'user-owned'
  }
  const input = readClaudeProfileObject(source)
  if (input.kind === 'unavailable') {
    throw new ClaudeProfileSurfaceError('unreadable', 'Personal Claude settings are unreadable')
  }
  const defaults = input.kind === 'present' ? input.value : {}
  const current = readClaudeProfileObject(target)
  // Replace a copy that does not parse, but never one that could not be read.
  if (current.kind === 'unavailable' && !(current.error instanceof SyntaxError)) {
    throw new ClaudeProfileSurfaceError('unreadable', 'Profile Claude settings are unreadable')
  }
  const lastSync = readClaudeProfileObject(record)
  // Without a record the default home wins whole, as every sync did before records.
  const settings =
    current.kind === 'present' && lastSync.kind === 'present'
      ? mergeClaudeProfileSettings(defaults, current.value, lastSync.value)
      : { ...defaults }
  const unchanged =
    current.kind === 'present'
      ? JSON.stringify(settings) === JSON.stringify(current.value)
      : current.kind === 'absent' && input.kind === 'absent'
  let outcome: ClaudeProfileSurfaceOutcome = 'unchanged'
  if (!unchanged) {
    writeFileAtomically(target, `${JSON.stringify(settings, null, 2)}\n`, {
      mode: input.kind === 'present' ? statSync(source).mode & 0o777 : 0o600
    })
    outcome = 'synced'
  }
  const next = createSettingsSyncRecord(defaults)
  if (
    JSON.stringify(next) !== JSON.stringify(lastSync.kind === 'present' ? lastSync.value : null)
  ) {
    writeFileAtomically(record, `${JSON.stringify(next)}\n`, { mode: 0o600 })
  }
  return outcome
}
