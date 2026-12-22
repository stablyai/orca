// Common TSP layout props (gap, align, flex sizing, extents, chat parts) → classes and inline style.
import type { CSSProperties } from 'react'
import type { TspDocNode, TspPropBag } from '../../../../../shared/tsp/tsp-document-contract'
import {
  readEnum,
  readNumber,
  readRecord,
  readString
} from '../../../../../shared/tsp/tsp-prop-readers'

export const TSP_GAP_CLASS: Readonly<Record<string, string>> = {
  none: 'gap-0',
  xs: 'gap-1',
  sm: 'gap-2',
  md: 'gap-3',
  lg: 'gap-4'
}

export const TSP_SPACER_CLASS: Readonly<Record<string, string>> = {
  none: 'h-0',
  xs: 'h-1',
  sm: 'h-2',
  md: 'h-3',
  lg: 'h-5'
}

export const TSP_ALIGN_CLASS: Readonly<Record<string, string>> = {
  start: 'items-start',
  center: 'items-center',
  end: 'items-end',
  stretch: 'items-stretch',
  baseline: 'items-baseline'
}

export const TSP_JUSTIFY_CLASS: Readonly<Record<string, string>> = {
  start: 'justify-start',
  between: 'justify-between',
  end: 'justify-end'
}

const EXTENT_RE = /^(\d+(?:\.\d+)?)(ch|lines)$/

/** A `TspExtent` (`"40ch"`, `"10lines"`, a 0–1 fraction) as a CSS length. */
export function tspExtentCss(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return `${Math.min(value, 1) * 100}%`
  }
  if (typeof value !== 'string') {
    return undefined
  }
  const match = EXTENT_RE.exec(value)
  if (!match) {
    return undefined
  }
  return match[2] === 'ch' ? `${match[1]}ch` : `${match[1]}lh`
}

function readExtent(props: TspPropBag, bound: 'min' | 'max', axis: 'w' | 'h'): string | undefined {
  const record = readRecord(props, bound)
  return record ? tspExtentCss(record[axis]) : undefined
}

/** Flex sizing and min/max bounds; a bounded height scrolls. */
export function tspBoxStyle(props: TspPropBag): CSSProperties | undefined {
  const style: CSSProperties = {}
  const grow = readNumber(props, 'grow')
  const shrink = readNumber(props, 'shrink')
  if (grow !== undefined) {
    style.flexGrow = grow
    style.minWidth = 0
  }
  if (shrink !== undefined) {
    style.flexShrink = shrink
  }
  const basis = props.basis
  if (basis === 'content' || basis === 'auto') {
    style.flexBasis = basis
  } else if (typeof basis === 'number') {
    style.flexBasis = tspExtentCss(basis)
  }
  const minW = readExtent(props, 'min', 'w')
  const minH = readExtent(props, 'min', 'h')
  const maxW = readExtent(props, 'max', 'w')
  const maxH = readExtent(props, 'max', 'h')
  if (minW) {
    style.minWidth = minW
  }
  if (minH) {
    style.minHeight = minH
  }
  if (maxW) {
    style.maxWidth = maxW
  }
  if (maxH) {
    style.maxHeight = maxH
    style.overflowY = 'auto'
  }
  return Object.keys(style).length > 0 ? style : undefined
}

export type TspChatPart =
  | 'prompt'
  | 'reply'
  | 'thought'
  | 'note'
  | 'working'
  | 'hud'
  | 'queue'
  | 'welcome'
  | 'notice'

const CHAT_PARTS: readonly TspChatPart[] = [
  'prompt',
  'reply',
  'thought',
  'note',
  'working',
  'hud',
  'queue',
  'welcome',
  'notice'
]

// omp names transcript blocks by role; hosts with chat capabilities may also get `chatPart`.
const OMP_ROLE_CHAT_PART: Readonly<Record<string, TspChatPart>> = {
  'omp.user': 'prompt',
  'omp.user.synthetic': 'prompt',
  'omp.user.collab': 'prompt',
  'omp.assistant': 'reply',
  'omp.assistant.rewound': 'reply',
  'omp.thinking': 'thought',
  'omp.thinking.live': 'thought',
  'omp.welcome': 'welcome',
  'omp.working': 'working',
  'omp.queue': 'queue',
  'omp.hud': 'hud'
}

/** The transcript part a node plays: its `chatPart`, else what omp's role implies. */
export function tspChatPart(node: TspDocNode): TspChatPart | undefined {
  const part = readEnum(node.props, 'chatPart', CHAT_PARTS)
  if (part) {
    return part
  }
  const role = readString(node.props, 'role')
  if (!role) {
    return undefined
  }
  return OMP_ROLE_CHAT_PART[role] ?? (role.startsWith('omp.notice.') ? 'notice' : undefined)
}

/** Container styling per chat part; `prompt` and `welcome` cards draw their own chrome. */
export const TSP_CHAT_PART_CLASS: Readonly<Record<TspChatPart, string>> = {
  prompt: '',
  reply: 'text-sm text-chat-foreground',
  thought: 'text-sm text-chat-foreground-faint',
  note: 'text-xs text-chat-foreground-faint',
  working: 'text-sm text-chat-foreground-faint',
  hud: 'text-xs text-chat-foreground-faint',
  queue: 'text-sm text-chat-foreground-faint',
  welcome: '',
  notice: 'text-xs text-chat-foreground-faint'
}
