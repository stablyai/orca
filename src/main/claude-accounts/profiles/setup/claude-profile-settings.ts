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
    const next = cursor[key]
    cursor = isSettingsObject(next) ? next : (cursor[key] = {})
  }
  const last = path.at(-1)!
  // An empty object in ~/.claude adds nothing to keys the account already has there.
  if (
    isSettingsObject(value) &&
    Object.keys(value).length === 0 &&
    isSettingsObject(cursor[last])
  ) {
    return
  }
  cursor[last] = value
}

function deleteAt(settings: SettingsObject, path: SettingsPath, defaults: SettingsObject): void {
  const parents: SettingsObject[] = []
  let cursor: unknown = settings
  for (const key of path.slice(0, -1)) {
    if (!isSettingsObject(cursor)) {
      return
    }
    parents.push(cursor)
    cursor = cursor[key]
  }
  if (!isSettingsObject(cursor)) {
    return
  }
  delete cursor[path.at(-1)!]
  // Drop objects this removal emptied, unless ~/.claude still has them.
  for (let depth = path.length - 1; depth > 0; depth--) {
    const owner = parents[depth - 1]
    const key = path[depth - 1]
    const child = owner[key]
    if (
      !isSettingsObject(child) ||
      Object.keys(child).length > 0 ||
      readAt(defaults, path.slice(0, depth)) !== undefined
    ) {
      return
    }
    delete owner[key]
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

type SettingsSyncRecord = {
  version: typeof RECORD_VERSION
  leaves: Record<string, string>
  lists: Record<string, string[]>
}

/** What ~/.claude held at the last sync. */
type LastSync = {
  unchanged: (path: SettingsPath, value: unknown) => boolean
  removedPaths: SettingsPath[]
  ruleEntries: (path: SettingsPath) => ReadonlySet<string> | null
}

function createSettingsSyncRecord(defaults: SettingsObject): SettingsSyncRecord {
  const leaves = settingsLeaves(defaults)
  return {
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
}

function readLastSync(record: SettingsObject, defaults: SettingsObject): LastSync {
  if (
    record.version === RECORD_VERSION &&
    isSettingsObject(record.leaves) &&
    isSettingsObject(record.lists)
  ) {
    const leaves = record.leaves
    const lists = record.lists
    const present = new Set(settingsLeaves(defaults).map(({ path }) => pathKey(path)))
    return {
      unchanged: (path, value) => leaves[pathKey(path)] === digestValue(value),
      // A recorded empty object that gained keys is still there, so not removed.
      removedPaths: Object.keys(leaves)
        .filter((key) => !present.has(key))
        .flatMap((key) => {
          const path: unknown = JSON.parse(key)
          const parts = Array.isArray(path) ? path.map(String) : []
          return parts.length > 0 && readAt(defaults, parts) === undefined ? [parts] : []
        }),
      ruleEntries: (path) => {
        const entries = lists[pathKey(path)]
        return Array.isArray(entries) ? new Set(entries.map(String)) : null
      }
    }
  }
  // Records before nested merging hold one digest of JSON.stringify per top-level key.
  return {
    unchanged: (path) =>
      record[path[0]] === digest(JSON.stringify(defaults[path[0]]) ?? 'undefined'),
    removedPaths: Object.keys(record)
      .filter((key) => !Object.hasOwn(defaults, key))
      .map((key) => [key]),
    ruleEntries: () => null
  }
}

/** Three-way merge per nested key: ~/.claude edits win, everything else keeps the account's copy. */
export function mergeClaudeProfileSettings(
  defaults: SettingsObject,
  current: SettingsObject,
  record: SettingsObject
): SettingsObject {
  const last = readLastSync(record, defaults)
  const settings = structuredClone(current)
  for (const path of last.removedPaths) {
    if (isRuleList(path)) {
      const kept = mergeRuleList([], readAt(settings, path), last.ruleEntries(path))
      if (kept.length > 0) {
        writeAt(settings, path, kept)
        continue
      }
    }
    deleteAt(settings, path, defaults)
  }
  for (const { path, value } of settingsLeaves(defaults)) {
    if (isRuleList(path) && Array.isArray(value)) {
      writeAt(settings, path, mergeRuleList(value, readAt(settings, path), last.ruleEntries(path)))
    } else if (isPolicySetting(path) || !last.unchanged(path, value)) {
      writeAt(settings, path, value)
    }
  }
  return settings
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
