// Runtime readers for `picker` props (wire: TspPickerProps); every field is checked, never cast.
import type { TspPropBag } from '../../../../../shared/tsp/tsp-document-contract'
import {
  isTspRecord,
  readArray,
  readBoolean,
  readEnum,
  readNumber,
  readRecord,
  readString,
  readStringArray,
  readText,
  readTone,
  toTspSpans,
  type TspSpan,
  type TspTone
} from '../../../../../shared/tsp/tsp-prop-readers'

export type TspPickerMark = { text: string; seed?: string; icon?: string; blob?: string }

export type TspPickerItemView = {
  id: string
  label: readonly TspSpan[]
  detail: readonly TspSpan[]
  icon?: string
  mark?: TspPickerMark
  dot?: TspTone
  mono: boolean
  facts: Readonly<Record<string, unknown>>
  badges: readonly { text: string; tone?: TspTone; title?: string }[]
  chips: readonly { text: string; on: boolean; auto: boolean }[]
  tone?: TspTone
  disabled?: string
  hits: readonly (readonly [number, number])[]
  depth: number
  title?: string
}

export type TspPickerColumnView = {
  id: string
  head?: string
  format: 'text' | 'num' | 'price' | 'bar' | 'time' | 'elapsed' | 'dim'
  priority: number
  min?: number
}

export type TspPickerChoice = {
  id: string
  label: readonly TspSpan[]
  icon?: string
  mark?: TspPickerMark
  count?: number
  group?: string
  disabled?: string
  dot?: TspTone
  on?: boolean
}

export type TspPickerActionView = {
  id: string
  label: string
  keys: readonly string[]
  primary: boolean
  danger: boolean
  end: boolean
  on: boolean
  head: boolean
  icon?: string
  disabled?: string
}

export type TspPickerLevelView = {
  label: string
  icon?: string
  detail?: string
  steps: readonly { id: string; label: string }[]
  value: string
  disabled?: string
}

export type TspPickerEntry =
  | { type: 'item'; item: TspPickerItemView }
  | { type: 'group'; key: string; label: readonly TspSpan[]; count?: number }

const COLUMN_FORMATS = ['text', 'num', 'price', 'bar', 'time', 'elapsed', 'dim'] as const

function records(props: TspPropBag, key: string): Readonly<Record<string, unknown>>[] {
  return readArray(props, key).filter(isTspRecord)
}

/** `disabled: true | "reason"` → the reason, '' for a bare true, undefined when enabled. */
function readDisabled(props: TspPropBag): string | undefined {
  const value = props.disabled
  return value === true ? '' : typeof value === 'string' ? value : undefined
}

export function readTspPickerMark(props: TspPropBag, key = 'mark'): TspPickerMark | undefined {
  const mark = readRecord(props, key)
  const text = mark ? readString(mark, 'text') : undefined
  if (!mark || text === undefined) {
    return undefined
  }
  return {
    text,
    seed: readString(mark, 'seed'),
    icon: readString(mark, 'icon'),
    blob: readString(mark, 'blob')
  }
}

function readHits(value: unknown): readonly (readonly [number, number])[] {
  if (!Array.isArray(value)) {
    return []
  }
  const hits: (readonly [number, number])[] = []
  for (const hit of value) {
    if (Array.isArray(hit) && typeof hit[0] === 'number' && typeof hit[1] === 'number') {
      hits.push([hit[0], hit[1]])
    }
  }
  return hits
}

function readItem(
  raw: Readonly<Record<string, unknown>>,
  hitsById: Readonly<Record<string, unknown>> | undefined
): TspPickerItemView | null {
  const id = readString(raw, 'id')
  if (id === undefined) {
    return null
  }
  const ownHits = readHits(raw.hits)
  return {
    id,
    label: readText(raw, 'label'),
    detail: readText(raw, 'detail'),
    icon: readString(raw, 'icon'),
    mark: readTspPickerMark(raw),
    dot: readTone(raw, 'dot'),
    mono: readBoolean(raw, 'mono') === true,
    facts: readRecord(raw, 'facts') ?? {},
    badges: records(raw, 'badges').flatMap((badge) => {
      const text = readString(badge, 'text')
      return text === undefined
        ? []
        : [{ text, tone: readTone(badge), title: readString(badge, 'title') }]
    }),
    chips: records(raw, 'chips').flatMap((chip) => {
      const text = readString(chip, 'text')
      return text === undefined
        ? []
        : [{ text, on: readBoolean(chip, 'on') === true, auto: readBoolean(chip, 'auto') === true }]
    }),
    tone: readTone(raw),
    disabled: readDisabled(raw),
    hits: ownHits.length > 0 ? ownHits : readHits(hitsById?.[id]),
    depth: Math.max(0, readNumber(raw, 'depth') ?? 0),
    title: readString(raw, 'title')
  }
}

/** Items in display order: `order` (ids and group heads) when sent, else `items` with `itemsAdd`/`itemsDel` applied. */
export function readTspPickerEntries(props: TspPropBag): TspPickerEntry[] {
  const hitsById = readRecord(props, 'hits')
  const byId = new Map<string, TspPickerItemView>()
  for (const raw of [...records(props, 'items'), ...records(props, 'itemsAdd')]) {
    const item = readItem(raw, hitsById)
    if (item) {
      byId.set(item.id, item)
    }
  }
  for (const id of readStringArray(props, 'itemsDel')) {
    byId.delete(id)
  }
  if (!Array.isArray(props.order)) {
    return [...byId.values()].map((item) => ({ type: 'item', item }))
  }
  const entries: TspPickerEntry[] = []
  for (const entry of readArray(props, 'order')) {
    if (typeof entry === 'string') {
      const item = byId.get(entry)
      if (item) {
        entries.push({ type: 'item', item })
      }
    } else if (isTspRecord(entry) && typeof entry.group === 'string') {
      entries.push({
        type: 'group',
        key: entry.group,
        label: toTspSpans(entry.label),
        count: readNumber(entry, 'count')
      })
    }
  }
  return entries
}

export function readTspPickerColumns(props: TspPropBag): TspPickerColumnView[] {
  return records(props, 'columns').flatMap((column) => {
    const id = readString(column, 'id')
    return id === undefined
      ? []
      : [
          {
            id,
            head: readString(column, 'head'),
            format: readEnum(column, 'format', COLUMN_FORMATS) ?? 'text',
            priority: readNumber(column, 'priority') ?? 0,
            min: readNumber(column, 'min')
          }
        ]
  })
}

/** Scopes, tabs and strip chips share one shape. */
export function readTspPickerChoices(
  props: TspPropBag | undefined,
  key: string
): TspPickerChoice[] {
  if (!props) {
    return []
  }
  return records(props, key).flatMap((raw) => {
    const id = readString(raw, 'id')
    return id === undefined
      ? []
      : [
          {
            id,
            label: readText(raw, 'label'),
            icon: readString(raw, 'icon'),
            mark: readTspPickerMark(raw),
            count: readNumber(raw, 'count'),
            group: readString(raw, 'group'),
            disabled: readDisabled(raw),
            dot: readTone(raw, 'dot'),
            on: readBoolean(raw, 'on')
          }
        ]
  })
}

export function readTspPickerActions(props: TspPropBag): TspPickerActionView[] {
  return records(props, 'actions').flatMap((raw) => {
    const id = readString(raw, 'id')
    const label = readString(raw, 'label')
    return id === undefined || label === undefined
      ? []
      : [
          {
            id,
            label,
            keys: readStringArray(raw, 'keys'),
            primary: readBoolean(raw, 'primary') === true,
            danger: readBoolean(raw, 'danger') === true,
            end: readBoolean(raw, 'end') === true,
            on: readBoolean(raw, 'on') === true,
            head: readBoolean(raw, 'head') === true,
            icon: readString(raw, 'icon'),
            disabled: readDisabled(raw)
          }
        ]
  })
}

export function readTspPickerLevel(props: TspPropBag): TspPickerLevelView | undefined {
  const level = readRecord(props, 'level')
  const label = level ? readString(level, 'label') : undefined
  const value = level ? readString(level, 'value') : undefined
  if (!level || label === undefined || value === undefined) {
    return undefined
  }
  const steps = records(level, 'steps').flatMap((step) => {
    const id = readString(step, 'id')
    const stepLabel = readString(step, 'label')
    return id === undefined || stepLabel === undefined ? [] : [{ id, label: stepLabel }]
  })
  return {
    label,
    icon: readString(level, 'icon'),
    detail: readString(level, 'detail'),
    steps,
    value,
    disabled: readDisabled(level)
  }
}

export function readTspPickerWindow(props: TspPropBag): { at: number; size: number } | undefined {
  const window = readRecord(props, 'window')
  const at = window ? readNumber(window, 'at') : undefined
  const size = window ? readNumber(window, 'size') : undefined
  return at === undefined || size === undefined
    ? undefined
    : { at: Math.max(0, at), size: Math.max(0, size) }
}
