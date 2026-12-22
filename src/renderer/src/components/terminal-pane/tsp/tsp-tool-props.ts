// A `tool` node's props, read once into the shape its card draws.
import type { TspPropBag } from '../../../../../shared/tsp/tsp-document-contract'
import {
  isTspRecord,
  readArray,
  readBoolean,
  readEnum,
  readNumber,
  readRecord,
  readString,
  readText,
  readTone,
  toTspSpans,
  type TspSpan,
  type TspTone
} from '../../../../../shared/tsp/tsp-prop-readers'
import type { TspRunState } from './TspRunStateGlyph'

export type TspToolStatus = 'pending' | 'running' | 'done' | 'error' | 'cancelled' | 'ask'
export type TspToolPreview = { lines: number } | { tail: number } | 'none' | 'children'
export type TspToolBadge = { text: string; tone?: TspTone; title?: string }
export type TspToolHeadAction = {
  id: string
  label: string
  icon?: string
  keys: readonly string[]
  primary: boolean
  danger: boolean
  on: boolean
  disabled?: string
}
export type TspToolScope = { id: string; label: string }
export type TspToolAsk = {
  text: readonly TspSpan[]
  /** Button labels; null hides that choice. */
  allow: string | null
  deny: string | null
  always: string | null
  scopes: readonly TspToolScope[]
  scope?: string
}
export type TspToolApproved = 'once' | 'session' | 'always' | 'denied'

export type TspToolView = {
  name: string
  title: readonly TspSpan[]
  target: readonly TspSpan[]
  targetKind: 'command' | 'path' | 'pattern' | 'query' | 'text'
  command?: string
  href?: string
  meta: readonly (readonly TspSpan[])[]
  badges: readonly TspToolBadge[]
  status: TspToolStatus
  took?: number
  exit?: number
  note: readonly TspSpan[]
  intent?: string
  expired: boolean
  tone?: TspTone
  frame: 'card' | 'inline'
  collapsible: boolean
  collapsed: boolean
  preview?: TspToolPreview
  tools: readonly TspToolHeadAction[]
  confirm?: 'card' | 'strip' | 'scopes'
  ask?: TspToolAsk
  approved?: TspToolApproved
}

const STATUSES: readonly TspToolStatus[] = [
  'pending',
  'running',
  'done',
  'error',
  'cancelled',
  'ask'
]
const TARGET_KINDS = ['command', 'path', 'pattern', 'query', 'text'] as const

export const TSP_TOOL_RUN_STATE: Readonly<Record<TspToolStatus, TspRunState>> = {
  pending: 'pending',
  running: 'running',
  done: 'done',
  error: 'failed',
  cancelled: 'cancelled',
  ask: 'ask'
}

function readPreview(props: TspPropBag): TspToolPreview | undefined {
  const value = props.preview
  if (value === 'none' || value === 'children') {
    return value
  }
  if (!isTspRecord(value)) {
    return undefined
  }
  const lines = readNumber(value, 'lines')
  if (lines !== undefined) {
    return { lines: Math.max(1, lines) }
  }
  const tail = readNumber(value, 'tail')
  return tail === undefined ? undefined : { tail: Math.max(1, tail) }
}

export function readTspBadges(props: TspPropBag): TspToolBadge[] {
  const badges: TspToolBadge[] = []
  for (const entry of readArray(props, 'badges')) {
    const text = isTspRecord(entry) ? readString(entry, 'text') : undefined
    if (isTspRecord(entry) && text) {
      badges.push({ text, tone: readTone(entry), title: readString(entry, 'title') })
    }
  }
  return badges
}

/** Disabled as a reason string; `true` reads as an empty reason. */
export function readTspDisabledReason(props: TspPropBag, key = 'disabled'): string | undefined {
  const value = props[key]
  return value === true ? '' : typeof value === 'string' ? value : undefined
}

function readHeadActions(props: TspPropBag): TspToolHeadAction[] {
  const actions: TspToolHeadAction[] = []
  for (const entry of readArray(props, 'tools')) {
    if (!isTspRecord(entry)) {
      continue
    }
    const id = readString(entry, 'id')
    if (!id) {
      continue
    }
    actions.push({
      id,
      label: readString(entry, 'label') ?? id,
      icon: readString(entry, 'icon'),
      keys: readArray(entry, 'keys').filter((key): key is string => typeof key === 'string'),
      primary: readBoolean(entry, 'primary') === true,
      danger: readBoolean(entry, 'danger') === true,
      on: readBoolean(entry, 'on') === true,
      disabled: readTspDisabledReason(entry)
    })
  }
  return actions
}

/** An ask choice: a label string, `null` or `false` to hide it, omitted for the default label. */
function readChoice(ask: TspPropBag, key: string, fallback: string | null): string | null {
  const value = ask[key]
  if (value === null || value === false) {
    return null
  }
  return typeof value === 'string' && value.length > 0 ? value : fallback
}

function readAsk(props: TspPropBag): TspToolAsk | undefined {
  const ask = readRecord(props, 'ask')
  if (!ask) {
    return undefined
  }
  const scopes: TspToolScope[] = []
  for (const entry of readArray(ask, 'scopes')) {
    if (typeof entry === 'string') {
      scopes.push({ id: entry, label: entry })
    } else if (isTspRecord(entry)) {
      const id = readString(entry, 'id')
      if (id) {
        scopes.push({ id, label: readString(entry, 'label') ?? id })
      }
    }
  }
  return {
    text: readText(ask, 'text'),
    allow: readChoice(ask, 'allow', 'Allow'),
    deny: readChoice(ask, 'deny', 'Deny'),
    always: readChoice(ask, 'always', null),
    scopes,
    scope: readString(ask, 'scope')
  }
}

export function readTspToolView(props: TspPropBag): TspToolView {
  const exit = readNumber(props, 'exit')
  return {
    name: readString(props, 'name') ?? '',
    title: readText(props, 'title'),
    target: readText(props, 'target'),
    targetKind: readEnum(props, 'targetKind', TARGET_KINDS) ?? 'text',
    command: readString(props, 'command'),
    href: readString(props, 'href'),
    meta: readArray(props, 'meta')
      .map((entry) => toTspSpans(entry))
      .filter((spans) => spans.length > 0),
    badges: readTspBadges(props),
    status: readEnum(props, 'status', STATUSES) ?? 'done',
    took: readNumber(props, 'took'),
    exit: exit === 0 ? undefined : exit,
    note: readText(props, 'note'),
    intent: readString(props, 'intent'),
    expired: readBoolean(props, 'expired') === true,
    tone: readTone(props),
    frame: readEnum(props, 'frame', ['card', 'inline'] as const) ?? 'card',
    collapsible: readBoolean(props, 'collapsible') === true,
    collapsed: readBoolean(props, 'collapsed') === true,
    preview: readPreview(props),
    tools: readHeadActions(props),
    confirm: readEnum(props, 'confirm', ['card', 'strip', 'scopes'] as const),
    ask: readAsk(props),
    approved: readEnum(props, 'approved', ['once', 'session', 'always', 'denied'] as const)
  }
}
