import type { ProviderRelayWorkMarker } from '../protocol/daemon-provider-relay-protocol'
import { leadingJsonEnvelope } from '#shared/json-stream/json-rpc-record-prefix'
import { jsonProperty } from '#shared/json-stream/json-value-property'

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

function keyOf(value: unknown, key: readonly (readonly string[])[][]): string | null {
  const parts: string[] = []
  for (const alternatives of key) {
    const found = alternatives
      .map((path) => at(value, path))
      .find((part) => typeof part === 'string' || typeof part === 'number')
    if (found === undefined) {
      return null
    }
    parts.push(String(found))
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
  const reply =
    (containerKey === 'result' || containerKey === 'error') &&
    properties.some(({ key, value }) => key === 'id' || (key === 'jsonrpc' && value === '2.0'))
  return containerKey === undefined || reply ? null : undefined
}

/** False for a reply (no name before its `result` or `error`) or a line named in `forgettable`:
 *  anything else, or a line the scan can't place, is output an app may need back. */
export function isProviderRelayKeptLine(line: string, forgettable: ReadonlySet<string>): boolean {
  const prefix = line.length > ENVELOPE_SCAN_CHARS ? line.slice(0, ENVELOPE_SCAN_CHARS) : line
  const { properties } = leadingJsonEnvelope(prefix, ENVELOPE_SCAN_OPTIONS)
  for (const { key, value } of properties) {
    if (key === 'method' || key === 'type') {
      return typeof value !== 'string' || !forgettable.has(value)
    }
    if (key === 'result' || key === 'error') {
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

type HidingEscapeTable = {
  readonly prefilter: RegExp
  readonly b0: number
  readonly b1: number
  readonly b2: number
  readonly b3: number
  readonly highCodes: ReadonlySet<number> | null
}

const SOLIDUS_BIT = 1 << (0x2f - 32)
// Static constant regex prefilters (avoiding TS100058) let YARR skip non-matching escapes in C++.
// Most marker values use only [0x40..0x7f] (letters/underscore), skipping Go's \u003c/\u003e/\u0026 in one scan.
const ASCII_40_7F_ESCAPE_RE = /\\u00[4-7][0-9a-fA-F]/
const ASCII_ESCAPE_RE = /\\u00[0-7][0-9a-fA-F]/
const ASCII_OR_SOLIDUS_RE = /\\u00[0-7][0-9a-fA-F]|\\\//
const ANY_UNICODE_RE = /\\u[0-9a-fA-F]{4}/
const ANY_UNICODE_OR_SOLIDUS_RE = /\\u[0-9a-fA-F]{4}|\\\//

const HEX_NIBBLE = new Int8Array(128).fill(-1)
for (let i = 0; i < 10; i += 1) {
  HEX_NIBBLE[0x30 + i] = i
}
for (let i = 0; i < 6; i += 1) {
  HEX_NIBBLE[0x61 + i] = 10 + i
  HEX_NIBBLE[0x41 + i] = 10 + i
}

/**
 * Bitmask lookup for JSON escapes that can spell one of `values`' characters (`\u00XX`, `\/`, or `\uXXXX`),
 * avoiding runtime RegExp compilation (`TS100058`).
 */
function hidingEscape(values: readonly string[]): HidingEscapeTable | null {
  let b0 = 0
  let b1 = 0
  let b2 = 0
  let b3 = 0
  let highCodes: Set<number> | null = null
  for (let i = 0; i < values.length; i += 1) {
    const value = values[i]
    for (let j = 0; j < value.length; j += 1) {
      const ch = value.charCodeAt(j)
      if (ch < 32) {
        b0 |= 1 << ch
      } else if (ch < 64) {
        b1 |= 1 << (ch - 32)
      } else if (ch < 96) {
        b2 |= 1 << (ch - 64)
      } else if (ch < 128) {
        b3 |= 1 << (ch - 96)
      } else {
        ;(highCodes ??= new Set()).add(ch)
      }
    }
  }
  if ((b0 | b1 | b2 | b3) === 0 && highCodes === null) {
    return null
  }
  const solidus = (b1 & SOLIDUS_BIT) !== 0
  const prefilter =
    highCodes !== null
      ? solidus
        ? ANY_UNICODE_OR_SOLIDUS_RE
        : ANY_UNICODE_RE
      : (b0 | b1) === 0
        ? ASCII_40_7F_ESCAPE_RE
        : solidus
          ? ASCII_OR_SOLIDUS_RE
          : ASCII_ESCAPE_RE
  return { prefilter, b0, b1, b2, b3, highCodes }
}

function tableHasAscii(table: HidingEscapeTable, cp: number): boolean {
  const mask = cp < 64 ? (cp < 32 ? table.b0 : table.b1) : cp < 96 ? table.b2 : table.b3
  return (mask & (1 << (cp & 31))) !== 0
}

function hasHidingEscape(line: string, table: HidingEscapeTable): boolean {
  if ((table.b1 & SOLIDUS_BIT) !== 0 && line.includes('\\/')) {
    return true
  }
  const high = table.highCodes
  const len = line.length
  const needle = high === null ? '\\u00' : '\\u'
  let pos = line.indexOf(needle)
  while (pos !== -1 && pos + 5 < len) {
    if (high === null) {
      const c2 = line.charCodeAt(pos + 4)
      const c3 = line.charCodeAt(pos + 5)
      if ((c2 | c3) < 128) {
        const n2 = HEX_NIBBLE[c2]
        const n3 = HEX_NIBBLE[c3]
        if (n2 >= 0 && n2 < 8 && n3 >= 0 && tableHasAscii(table, (n2 << 4) | n3)) {
          return true
        }
      }
    } else {
      const c0 = line.charCodeAt(pos + 2)
      const c1 = line.charCodeAt(pos + 3)
      const c2 = line.charCodeAt(pos + 4)
      const c3 = line.charCodeAt(pos + 5)
      if ((c0 | c1 | c2 | c3) < 128) {
        const n0 = HEX_NIBBLE[c0]
        const n1 = HEX_NIBBLE[c1]
        const n2 = HEX_NIBBLE[c2]
        const n3 = HEX_NIBBLE[c3]
        if ((n0 | n1 | n2 | n3) >= 0) {
          const cp = (n0 << 12) | (n1 << 8) | (n2 << 4) | n3
          if (cp < 128 ? tableHasAscii(table, cp) : high.has(cp)) {
            return true
          }
        }
      }
    }
    pos = line.indexOf(needle, pos + needle.length)
  }
  return false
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
    this.anyHiding = hidingEscape(
      markers.flatMap((marker) => (marker.when ?? []).filter((test) => !test.not).map((t) => t.is))
    )
    this.needles = markers.map((marker) => {
      const values = (marker.when ?? []).filter((test) => !test.not).map((test) => test.is)
      return {
        name: marker.name,
        quoted: JSON.stringify(marker.name),
        values: values.map((value) => JSON.stringify(value)),
        hiding: hidingEscape(values)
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
    const needles = this.needles
    for (let i = 0; i < needles.length; i += 1) {
      if (carried && this.markers[i].effect === 'start') {
        continue
      }
      const marker = needles[i]
      if (scanned === undefined ? !line.includes(marker.quoted) : marker.name !== scanned) {
        continue
      }
      const values = marker.values
      let allValuesPresent = true
      for (let j = 0; j < values.length; j += 1) {
        if (!line.includes(values[j])) {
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
    for (let i = 0; i < this.markers.length; i += 1) {
      const marker = this.markers[i]
      if (marker.name !== name || (scope === 'carried' && marker.effect === 'start')) {
        continue
      }
      const when = marker.when
      if (when !== undefined) {
        let matched = true
        for (let j = 0; j < when.length; j += 1) {
          if (!holds(value, when[j])) {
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
          const keys = tasks.flatMap((task) => keyOf(task, marker.key) ?? [])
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
      this.groups.set(group, new Set(keys.map(providerRelayWorkKey)))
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
      open[group] = [...tasks].map((key) => key.split(KEY_SEPARATOR))
    }
    if (this.overflowed && !handed) {
      open[UNACCOUNTED_GROUP] = [['unaccounted']]
    }
    return open
  }

  /** The tasks that ended here, as key parts per group. */
  endedKeys(): Record<string, string[][]> | null {
    const ended: Record<string, string[][]> = {}
    for (const [group, tasks] of this.ended) {
      ended[group] = [...tasks].map((key) => key.split(KEY_SEPARATOR))
    }
    return this.ended.size > 0 ? ended : null
  }

  /** More work than it can count, or lines it never saw: the open work is unknown. */
  get unaccounted(): boolean {
    return this.overflowed
  }

  /** Work the daemon can't account for; the agent is never idle-stopped after it. */
  overflow(): void {
    this.overflowed = true
  }

  apply(change: ProviderRelayWorkChange): void {
    const tasks = this.groups.get(change.group) ?? new Set<string>()
    this.groups.set(change.group, tasks)
    const ended = this.ended.get(change.group) ?? new Set<string>()
    const end = (key: string): void => {
      tasks.delete(key)
      if (ended.size < MAX_GROUP_TASKS) {
        ended.add(key)
        this.ended.set(change.group, ended)
      }
    }
    if (change.effect === 'roster') {
      const next = new Set(change.keys)
      ;[...tasks].filter((key) => !next.has(key)).forEach(end)
      next.forEach((key) => tasks.add(key))
    } else if (change.effect === 'start') {
      tasks.add(change.key)
      ended.delete(change.key)
    } else {
      const under = change.key + KEY_SEPARATOR
      ;[...tasks].filter((key) => key === change.key || key.startsWith(under)).forEach(end)
    }
    if (tasks.size > MAX_GROUP_TASKS) {
      this.overflowed = true
    }
  }
}
