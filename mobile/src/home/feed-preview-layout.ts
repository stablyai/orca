import AsyncStorage from '@react-native-async-storage/async-storage'
import { useEffect, useState, useSyncExternalStore } from 'react'
import { createListenerSet } from '../../../src/shared/collections/listener-set'

/** Feed's last settled shape on this phone: counts and Active row heights only, never names or content. */
export const FEED_PREVIEW_LAYOUT_KEY = 'orca:feedPreviewLayout:v1'
const MAX_ROWS = 3

export type FeedActiveLayout = {
  count: number
  /** Measured heights of the first rows shown, in order (at most three). */
  heights: readonly number[]
  width: number
  fontScale: number
}
export type FeedPreviewLayout = {
  botsTotal?: number
  computerCount?: number
  active?: FeedActiveLayout
  /** Needs you and Working together, as tall as they last settled. */
  agentsHeight?: number
  /** Bots listed under the Bots tab's Needs you, counted to one past its preview. */
  botsAsking?: number
}
type Field = keyof FeedPreviewLayout
const FIELDS: readonly Field[] = [
  'botsTotal',
  'computerCount',
  'active',
  'agentsHeight',
  'botsAsking'
]

const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0
const isPositive = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0

function decodeActive(value: unknown): FeedActiveLayout | undefined {
  if (typeof value !== 'object' || value === null) {
    return undefined
  }
  const count: unknown = Reflect.get(value, 'count')
  const heights: unknown = Reflect.get(value, 'heights')
  const width: unknown = Reflect.get(value, 'width')
  const fontScale: unknown = Reflect.get(value, 'fontScale')
  if (
    !isCount(count) ||
    !Array.isArray(heights) ||
    heights.length !== Math.min(count, MAX_ROWS) ||
    !heights.every(isPositive) ||
    !isPositive(width) ||
    !isPositive(fontScale)
  ) {
    return undefined
  }
  return { count: Math.min(count, MAX_ROWS), heights, width, fontScale }
}

/** Each field stands alone: a missing or corrupt one falls back without dropping the others. */
export function decodeFeedPreviewLayout(raw: string | null): FeedPreviewLayout {
  let parsed: unknown = null
  try {
    parsed = raw ? JSON.parse(raw) : null
  } catch {
    return {}
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return {}
  }
  const botsTotal: unknown = Reflect.get(parsed, 'botsTotal')
  const computerCount: unknown = Reflect.get(parsed, 'computerCount')
  const active = decodeActive(Reflect.get(parsed, 'active'))
  const agentsHeight: unknown = Reflect.get(parsed, 'agentsHeight')
  const botsAsking: unknown = Reflect.get(parsed, 'botsAsking')
  return {
    ...(isCount(botsTotal) ? { botsTotal } : {}),
    ...(isCount(computerCount) ? { computerCount } : {}),
    ...(active ? { active } : {}),
    ...(isPositive(agentsHeight) ? { agentsHeight } : {}),
    ...(isCount(botsAsking) ? { botsAsking } : {})
  }
}

let layout: FeedPreviewLayout = {}
// Fields this launch already settled (or cleared): a late boot read never overwrites them.
const written = new Set<Field>()
// What this launch last read or wrote on disk; undefined until either happens.
let persisted: string | null | undefined
// A failed boot read looks like an empty one, so the first unpair this launch always removes the key.
let removedOnce = false
let writeChain: Promise<void> = Promise.resolve()
const listeners = createListenerSet()

export function getFeedPreviewLayout(): FeedPreviewLayout {
  return layout
}

export const subscribeFeedPreviewLayout = listeners.subscribe

function persist(): void {
  const next = FIELDS.some((field) => layout[field] !== undefined) ? JSON.stringify(layout) : null
  if (next === persisted) {
    return
  }
  persisted = next
  writeChain = writeChain
    .then(() =>
      next === null
        ? AsyncStorage.removeItem(FEED_PREVIEW_LAYOUT_KEY)
        : AsyncStorage.setItem(FEED_PREVIEW_LAYOUT_KEY, next)
    )
    // Best effort: a failed write only costs the next launch its prediction.
    .catch(() => undefined)
}

/** Takes the boot batch's read; a failed read keeps defaults and never clears what is stored. */
export function seedFeedPreviewLayout(read: Promise<string | null>): void {
  void read.then(
    (raw) => {
      const stored = decodeFeedPreviewLayout(raw)
      const kept: FeedPreviewLayout = { ...stored }
      for (const field of written) {
        delete kept[field]
      }
      // Before the read lands, memory holds only fields this launch wrote.
      layout = { ...kept, ...layout }
      if (written.size > 0) {
        persist()
      } else {
        persisted = raw
      }
      listeners.notify()
    },
    () => undefined
  )
}

function sameActive(a: FeedActiveLayout | undefined, b: FeedActiveLayout | undefined): boolean {
  return (
    a === b ||
    (a !== undefined &&
      b !== undefined &&
      a.count === b.count &&
      a.width === b.width &&
      a.fontScale === b.fontScale &&
      a.heights.length === b.heights.length &&
      a.heights.every((height, at) => height === b.heights[at]))
  )
}

function normalizeActive(value: FeedActiveLayout | undefined): FeedActiveLayout | undefined {
  return value ? { ...value, count: Math.min(value.count, MAX_ROWS) } : undefined
}

/** Records a settled section's shape for the next cold open; never redraws the Feed that settled it. */
export function recordFeedPreviewLayout(patch: FeedPreviewLayout): void {
  let changed = false
  const next = { ...layout }
  for (const field of FIELDS) {
    if (!(field in patch)) {
      continue
    }
    written.add(field)
    if (field === 'active') {
      const active = normalizeActive(patch.active)
      if (!sameActive(layout.active, active)) {
        changed = true
        next.active = active
      }
      continue
    }
    const value = patch[field]
    if (layout[field] !== value) {
      changed = true
      next[field] = value
    }
  }
  if (changed) {
    layout = next
    persist()
  }
}

/** Unpairing the last computer leaves nothing to predict. */
export function clearFeedPreviewLayout(): void {
  for (const field of FIELDS) {
    written.add(field)
  }
  layout = {}
  if (!removedOnce) {
    removedOnce = true
    persisted = undefined
  }
  persist()
}

const REVEAL_DELAY_MS = 150

/** True from the first render `value` is, for the rest of the mount. */
export function useLatch(value: boolean): boolean {
  const [latched, setLatched] = useState(value)
  if (value && !latched) {
    setLatched(true)
  }
  return latched || value
}

/** True once `started` has held for `ms`, for the rest of the mount. */
export function useWaitOver(started: boolean, ms: number): boolean {
  const [over, setOver] = useState(false)
  useEffect(() => {
    if (!started || over) {
      return undefined
    }
    const timer = setTimeout(() => setOver(true), ms)
    return () => clearTimeout(timer)
  }, [started, over, ms])
  return over
}

/** Placeholders keep their room invisibly at first, so a fast or cached load never flashes them. */
export function useDelayedReveal(waiting: boolean): boolean {
  const [revealed, setRevealed] = useState(false)
  useEffect(() => {
    if (!waiting || revealed) {
      return undefined
    }
    const timer = setTimeout(() => setRevealed(true), REVEAL_DELAY_MS)
    return () => clearTimeout(timer)
  }, [waiting, revealed])
  return revealed
}

/** The last settled shape, taking a late boot read only until placeholders show, so none resize. */
export function usePreviewLayout(revealed: boolean) {
  const live = useSyncExternalStore(subscribeFeedPreviewLayout, getFeedPreviewLayout)
  const [frozen, setFrozen] = useState(live)
  if (!revealed && frozen !== live) {
    setFrozen(live)
  }
  return revealed ? frozen : live
}
