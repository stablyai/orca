import type { ProviderRelayWorkMarker } from '../protocol/daemon-provider-relay-protocol'
import { leadingJsonEnvelope } from '#shared/json-stream/json-rpc-record-prefix'
import { jsonProperty } from '#shared/json-stream/json-value-property'
import {
  buildHidingEscapeTable,
  hasHidingEscape,
  type HidingEscapeTable
} from './provider-relay-work-marker-escapes'

/** More open tasks than this in one group reads as busy rather than growing without bound. */
const MAX_GROUP_TASKS = 1_024
/** Roster JSON strings larger than this (matching Pi's roster cap) are skipped without changing state. */
const MAX_ROSTER_JSON_BYTES = 256 * 1024

/** One parsed marker line: a task opened or closed, or a group restated. */
export type ProviderRelayWorkChange =
  | { group: string; effect: 'start' | 'end'; key: string }
  | { group: string; effect: 'roster'; keys: string[] }

export const KEY_SEPARATOR = '\u0000'
/** No marker names it, so nothing ends it: a chat that carries it never idle-stops. */
const UNACCOUNTED_GROUP = 'unaccounted-work'

export function providerRelayWorkKey(parts: readonly string[]): string {
  return parts.join(KEY_SEPARATOR)
}

function at(value: unknown, path: readonly string[]): unknown {
  let current = value
  for (const part of path) {
    current = jsonProperty(current, part)
  }
  return current
}

/** Walks a roster marker's `list` path, parsing at most one bounded JSON-string step (e.g. Pi `setStatus`). */
function rosterTasks(value: unknown, path: readonly string[]): unknown[] | null {
  if (path.length === 0) {
    return Array.isArray(value) ? value : null
  }
  let current = value
  let parsedString = false
  for (let i = 0; i < path.length; i += 1) {
    current = jsonProperty(current, path[i])
    if (i < path.length - 1) {
      if (current === undefined || current === null || current === '') {
        return []
      }
      if (typeof current === 'string') {
        if (
          parsedString ||
          current.length > MAX_ROSTER_JSON_BYTES ||
          Buffer.byteLength(current, 'utf8') > MAX_ROSTER_JSON_BYTES
        ) {
          return null
        }
        try {
          current = JSON.parse(current)
        } catch {
          return null
        }
        if (typeof current !== 'object' || current === null || Array.isArray(current)) {
          return null
        }
        parsedString = true
      }
    }
  }
  if (parsedString && current === undefined) {
    return []
  }
  return Array.isArray(current) ? current : null
}

function firstAlternativeKeyPart(
  value: unknown,
  alternatives: readonly (readonly string[])[]
): string | null {
  for (const path of alternatives) {
    const part = at(value, path)
    if (typeof part === 'string') {
      return part
    }
    if (typeof part === 'number') {
      return String(part)
    }
  }
  return null
}

function keyOf(value: unknown, key: readonly (readonly string[])[][]): string | null {
  if (key.length === 1) {
    return firstAlternativeKeyPart(value, key[0])
  }
  const parts: string[] = []
  for (const alternatives of key) {
    const part = firstAlternativeKeyPart(value, alternatives)
    if (part === null) {
      return null
    }
    parts.push(part)
  }
  return providerRelayWorkKey(parts)
}

/** The envelope scan reads at most this much of a line, and never walks into a payload. */
const ENVELOPE_SCAN_CHARS = 4096
const ENVELOPE_MAX_FIELDS = 32
const ENVELOPE_SCAN_OPTIONS = {
  stopAtContainer: true,
  maxFields: ENVELOPE_MAX_FIELDS
} as const

/**
 * A line's top-level `method` (else `type`) from its leading envelope, without parsing it; undefined
 * when the scan couldn't decide (a field cut off, or the name after the payload).
 */
function scannedName(line: string): string | null | undefined {
  const prefix = line.length > ENVELOPE_SCAN_CHARS ? line.slice(0, ENVELOPE_SCAN_CHARS) : line
  const { properties, complete, containerKey } = leadingJsonEnvelope(prefix, ENVELOPE_SCAN_OPTIONS)
  let methodSeen = false
  let methodValue: unknown
  let typeSeen = false
  let typeValue: unknown
  for (let i = 0; i < properties.length; i += 1) {
    const property = properties[i]
    if (property.key === 'method') {
      if (methodSeen) {
        return undefined
      }
      methodSeen = true
      methodValue = property.value
    } else if (property.key === 'type') {
      if (typeSeen) {
        return undefined
      }
      typeSeen = true
      typeValue = property.value
    }
  }
  if (methodSeen && typeof methodValue === 'string') {
    return methodValue
  }
  if (typeSeen && typeof typeValue === 'string') {
    return typeValue
  }
  if (methodSeen || typeSeen || !complete) {
    return undefined
  }
  // A JSON-RPC reply can put its id after the payload. Claude errors may precede type.
  let reply = false
  if (containerKey === 'result' || containerKey === 'error') {
    for (const property of properties) {
      if (property.key === 'id' || (property.key === 'jsonrpc' && property.value === '2.0')) {
        reply = true
        break
      }
    }
  }
  return containerKey === undefined || reply ? null : undefined
}

/** False for a reply (no name before its `result` or `error`) or a line named in `forgettable`:
 *  anything else, or a line the scan can't place, is output an app may need back. */
export function isProviderRelayKeptLine(line: string, forgettable: ReadonlySet<string>): boolean {
  const prefix = line.length > ENVELOPE_SCAN_CHARS ? line.slice(0, ENVELOPE_SCAN_CHARS) : line
  const { properties } = leadingJsonEnvelope(prefix, ENVELOPE_SCAN_OPTIONS)
  for (const property of properties) {
    if (property.key === 'method' || property.key === 'type') {
      return typeof property.value !== 'string' || !forgettable.has(property.value)
    }
    if (property.key === 'result' || property.key === 'error') {
      return false
    }
  }
  return true
}

/** A keep-alive is a few dozen chars; a longer line is never transport-only. */
const QUIET_MAX_CHARS = 256

/** True for a short line whose top-level name is one of `names` (a transport-only line). */
export function isProviderRelayQuietLine(line: string, names: ReadonlySet<string>): boolean {
  if (names.size === 0 || line.length > QUIET_MAX_CHARS) {
    return false
  }
  const name = scannedName(line)
  return typeof name === 'string' && names.has(name)
}

/**
 * Reads agent lines against the app's markers. A line is parsed only when its scanned name is a
 * marker's and it contains every value that marker's `when` requires (so a busy notification like
 * a streaming update is parsed only when it can be the one that matters).
 */
export class ProviderRelayWorkReader {
  /** Per marker: its quoted name, the quoted values its positive `when` tests need, and the
   *  escapes that can spell them. */
  private readonly needles: {
    name: string
    effect: ProviderRelayWorkMarker['effect']
    quoted: string
    values: string[]
    hiding: HidingEscapeTable | null
  }[]

  /** Any escape that can spell any marker's value: one test per line before each marker's own. */
  private readonly anyHiding: HidingEscapeTable | null
  private readonly endableGroups: ReadonlySet<string>

  constructor(private readonly markers: readonly ProviderRelayWorkMarker[]) {
    this.endableGroups = new Set(
      markers.flatMap((marker) => (marker.effect === 'start' ? [] : [marker.group]))
    )
    this.anyHiding = buildHidingEscapeTable(
      markers.flatMap((marker) => (marker.when ?? []).filter((test) => !test.not).map((t) => t.is))
    )
    this.needles = markers.map((marker) => {
      const values = (marker.when ?? []).filter((test) => !test.not).map((test) => test.is)
      return {
        name: marker.name,
        effect: marker.effect,
        quoted: JSON.stringify(marker.name),
        values: values.map((value) => JSON.stringify(value)),
        hiding: buildHidingEscapeTable(values)
      }
    })
  }

  private mayMatch(line: string, carried: boolean): boolean {
    const scanned = scannedName(line)
    if (scanned === null) {
      return false
    }
    // Only a line its name can match is searched for values or escapes; others cost one scan.
    let hides: boolean | undefined
    for (const marker of this.needles) {
      if (carried && marker.effect === 'start') {
        continue
      }
      if (scanned === undefined ? !line.includes(marker.quoted) : marker.name !== scanned) {
        continue
      }
      let allValuesPresent = true
      for (const value of marker.values) {
        if (!line.includes(value)) {
          allValuesPresent = false
          break
        }
      }
      if (allValuesPresent) {
        return true
      }
      if (
        marker.hiding !== null &&
        (hides ??=
          this.anyHiding !== null &&
          this.anyHiding.prefilter.test(line) &&
          hasHidingEscape(line, this.anyHiding)) &&
        marker.hiding.prefilter.test(line) &&
        hasHidingEscape(line, marker.hiding)
      ) {
        return true
      }
    }
    return false
  }

  /** Of `open`, the groups some marker can end or restate (`endable`), or the rest: work in
   *  those never changes here, so reading lines for it is waste. */
  endable(open: Record<string, string[][]>, endable = true): Record<string, string[][]> {
    return Object.fromEntries(
      Object.entries(open).filter(([group]) => this.endableGroups.has(group) === endable)
    )
  }

  /** Whether `work` holds any open task in a group some marker can end or restate. */
  hasEndable(work: ProviderRelayOpenWork): boolean {
    return work.hasOpenIn(this.endableGroups)
  }

  read(line: string, scope?: 'carried'): ProviderRelayWorkChange[] {
    if (!this.mayMatch(line, scope === 'carried')) {
      return []
    }
    let value: unknown
    try {
      value = JSON.parse(line)
    } catch {
      return []
    }
    return this.readValue(value, scope)
  }

  /** A message already parsed (a reader that has it needn't parse its line again). */
  readValue(value: unknown, scope?: 'carried'): ProviderRelayWorkChange[] {
    if (typeof value !== 'object' || value === null) {
      return []
    }
    const method = jsonProperty(value, 'method')
    const type = jsonProperty(value, 'type')
    const name = typeof method === 'string' ? method : typeof type === 'string' ? type : null
    const changes: ProviderRelayWorkChange[] = []
    for (const marker of this.markers) {
      if (marker.name !== name || (scope === 'carried' && marker.effect === 'start')) {
        continue
      }
      if (marker.when !== undefined) {
        let matched = true
        for (const test of marker.when) {
          if (!holds(value, test)) {
            matched = false
            break
          }
        }
        if (!matched) {
          continue
        }
      }
      if (marker.effect === 'roster') {
        const tasks = rosterTasks(value, marker.list ?? [])
        if (tasks !== null) {
          const keys: string[] = []
          for (const task of tasks) {
            const taskKey = keyOf(task, marker.key)
            if (taskKey !== null) {
              keys.push(taskKey)
            }
          }
          changes.push({ group: marker.group, effect: 'roster', keys })
        }
        continue
      }
      const key = keyOf(value, marker.key)
      if (key !== null) {
        changes.push({ group: marker.group, effect: marker.effect, key })
      }
    }
    return changes
  }
}

function holds(value: unknown, test: { path: string[]; is: string; not?: true }): boolean {
  return (at(value, test.path) === test.is) !== (test.not === true)
}

/** The open tasks, per group; busy while any is open or a group outgrew its bound. */
export class ProviderRelayOpenWork {
  private readonly groups = new Map<string, Set<string>>()
  /** Tasks that ended here, so the next app (which never saw them start) can restate and settle them. */
  private readonly ended = new Map<string, Set<string>>()
  private overflowed = false

  constructor(open: Record<string, string[][]>) {
    for (const [group, keys] of Object.entries(open)) {
      const set = new Set<string>()
      for (const parts of keys) {
        set.add(providerRelayWorkKey(parts))
      }
      this.groups.set(group, set)
    }
  }

  get busy(): boolean {
    return this.overflowed || this.knownBusy
  }

  /** Work it saw start and not end (overflow aside). */
  get knownBusy(): boolean {
    return this.hasOpenIn()
  }

  /** Whether any group (or any group in `groups`) currently holds an open task. */
  hasOpenIn(groups?: ReadonlySet<string>): boolean {
    for (const [group, tasks] of this.groups) {
      if (tasks.size > 0 && (!groups || groups.has(group))) {
        return true
      }
    }
    return false
  }

  /** Open work in any group but `group`, leaving out tasks whose own id is still `awaitingStart`. */
  openOutside(group: string, awaitingStart: (itemId: string) => boolean): boolean {
    for (const [name, tasks] of this.groups) {
      if (name === group) {
        continue
      }
      for (const key of tasks) {
        if (!awaitingStart(key.slice(key.lastIndexOf(KEY_SEPARATOR) + 1))) {
          return true
        }
      }
    }
    return false
  }

  /**
   * The open tasks as key parts per group; work it couldn't account for is one task of its own,
   * except `handed` to an attaching app, which replays those lines from its cursor and sees it.
   */
  keys(handed = false): Record<string, string[][]> {
    const open: Record<string, string[][]> = {}
    for (const [group, tasks] of this.groups) {
      const parts: string[][] = []
      for (const key of tasks) {
        parts.push(key.split(KEY_SEPARATOR))
      }
      open[group] = parts
    }
    if (this.overflowed && !handed) {
      open[UNACCOUNTED_GROUP] = [['unaccounted']]
    }
    return open
  }

  /** The tasks that ended here, as key parts per group. */
  endedKeys(): Record<string, string[][]> | null {
    if (this.ended.size === 0) {
      return null
    }
    const ended: Record<string, string[][]> = {}
    for (const [group, tasks] of this.ended) {
      const parts: string[][] = []
      for (const key of tasks) {
        parts.push(key.split(KEY_SEPARATOR))
      }
      ended[group] = parts
    }
    return ended
  }

  /** More work than it can count, or lines it never saw: the open work is unknown. */
  get unaccounted(): boolean {
    return this.overflowed
  }

  /** Work the daemon can't account for; the agent is never idle-stopped after it. */
  overflow(): void {
    this.overflowed = true
  }

  private endTask(group: string, tasks: Set<string>, key: string): void {
    tasks.delete(key)
    let ended = this.ended.get(group)
    if (ended === undefined) {
      ended = new Set<string>()
      this.ended.set(group, ended)
    }
    if (ended.size < MAX_GROUP_TASKS) {
      ended.add(key)
    }
  }

  apply(change: ProviderRelayWorkChange): void {
    let tasks = this.groups.get(change.group)
    if (tasks === undefined) {
      tasks = new Set<string>()
      this.groups.set(change.group, tasks)
    }
    if (change.effect === 'start') {
      tasks.add(change.key)
      this.ended.get(change.group)?.delete(change.key)
    } else if (change.effect === 'roster') {
      if (tasks.size > 0) {
        const next = new Set(change.keys)
        for (const key of tasks) {
          if (!next.has(key)) {
            this.endTask(change.group, tasks, key)
          }
        }
      }
      for (const key of change.keys) {
        tasks.add(key)
      }
    } else {
      const under = change.key + KEY_SEPARATOR
      for (const key of tasks) {
        if (key === change.key || key.startsWith(under)) {
          this.endTask(change.group, tasks, key)
        }
      }
    }
    if (tasks.size > MAX_GROUP_TASKS) {
      this.overflowed = true
    }
  }
}
