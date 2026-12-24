import { memoryJournalMap } from '../journal-memory-collections'
import type { JournalReducerState } from '../projection/journal-reducer'

// Every reducer field has a storage home; queue splits its revision from its keyed cards.
export const journalStateLayout = {
  queries: 'prepared',
  sessionId: 'scalar',
  epoch: 'scalar',
  lastSequence: 'scalar',
  lastActivityAt: 'scalar',
  oldestSequence: 'scalar',
  highestFence: 'scalar',
  items: 'items',
  itemFences: 'map',
  itemExecutionOwners: 'map',
  itemLaunchAccounts: 'map',
  providerActivityAt: 'map',
  tombstones: 'map',
  removedTurnIds: 'set',
  submissions: 'map',
  inputEntries: 'map',
  inputCards: 'map',
  receipts: 'map',
  aliases: 'map',
  itemEchoes: 'map',
  appliedSettlementIds: 'set',
  derivedTurnScope: 'scalar',
  latestAcceptedTurnSequence: 'scalar',
  queuePauseMarks: 'scalar',
  stoppedHistoryCarried: 'map',
  queuedHandOffPlaces: 'map',
  normalizedHandOffs: 'set',
  queue: 'queue',
  historyOrigin: 'scalar',
  contextBoundary: 'scalar',
  inputs: 'prepared'
} as const satisfies Record<
  keyof JournalReducerState,
  'scalar' | 'items' | 'map' | 'set' | 'queue' | 'prepared'
>

type ScalarKey = {
  [K in keyof typeof journalStateLayout]: (typeof journalStateLayout)[K] extends 'scalar' | 'queue'
    ? K
    : never
}[keyof typeof journalStateLayout]

type Collection = { path: string; entries: Iterable<[unknown, unknown]> }

export function journalStateScalars(state: JournalReducerState, format: 2 | 3 = 3): string {
  const { manualStop, ...marks } = state.queuePauseMarks
  const stop = marks.latestStop
  return JSON.stringify({
    sessionId: state.sessionId,
    epoch: state.epoch,
    lastSequence: state.lastSequence,
    lastActivityAt: state.lastActivityAt,
    oldestSequence: state.oldestSequence,
    highestFence: state.highestFence,
    derivedTurnScope: state.derivedTurnScope.snapshot(),
    latestAcceptedTurnSequence: state.latestAcceptedTurnSequence,
    queuePauseMarks: {
      ...marks,
      ...(format === 3 && manualStop !== undefined ? { manualStop } : {}),
      latestStop: stop && { sequence: stop.sequence, event: stop.event }
    },
    queue: { revision: state.queue.revision },
    ...(state.contextBoundary > 1 ? { contextBoundary: state.contextBoundary } : {})
  } satisfies Record<Exclude<ScalarKey, 'contextBoundary' | 'historyOrigin'>, unknown> & {
    contextBoundary?: number
  })
}

export function journalStateCollections(state: JournalReducerState): Collection[] {
  return Object.entries(state).flatMap<Collection>(([path, value]) => {
    if (value instanceof Map) {
      return [{ path, entries: value }]
    }
    if (value instanceof Set) {
      return [{ path, entries: value.entries() }]
    }
    if (path === 'queue') {
      return [{ path: 'queue.cards', entries: memoryJournalMap(state.queue.cards) }]
    }
    return []
  })
}

/** Entry tuples preserve an undefined echo declaration without turning it into null. */
export function journalEntryJson(
  key: unknown,
  value: unknown,
  replacer?: (key: string, value: unknown) => unknown
): string {
  return JSON.stringify(value === undefined ? [key] : [key, value], replacer)
}
