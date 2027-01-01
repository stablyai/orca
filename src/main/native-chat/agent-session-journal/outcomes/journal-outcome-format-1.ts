import type { JournalKeyedMap, JournalKeyedSet } from '../in-memory/journal-keyed-storage'
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { AgentJournalTurnScopeSchema } from '#shared/agent-session/journal/agent-session-journal-schemas'
import { AgentSessionExecutionOptionsSchema } from '#shared/agent-session/options/protocol/agent-session-execution-options'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { JournalReducerState } from '../projection/journal-reducer'
import type { JournalHistoryOrigin } from '../context-epochs/journal-history-origin'
import type { JournalStopEvent } from '../durable-rows/journal-row-schema'
import {
  storedFailureFact,
  storedItem,
  storedMessageBody,
  storedProviderHandle,
  storedSubmission
} from '../durable-rows/journal-storage-schema'
import {
  storageVerdict,
  strictStorage,
  type StorageDeclaresAll,
  type UndeclaredStorageKeys
} from '../durable-rows/journal-storage-strict'

// Outcome format 1. A record keeps this meaning whatever the reducer becomes, and a build refuses a
// record holding a key it does not declare. So an added optional key needs no new format; a changed
// meaning, a removed or renamed key, a loosened type or a changed record key does, with its own
// records and decoder beside these. Its fields copy reducer bookkeeping, so changing what one of
// those means is a format change too. The golden fixture must keep decoding.
export const JOURNAL_OUTCOME_FORMAT_1 = 1

const number = lazyZodSchema(() => z.number().finite())
const cursor = lazyZodSchema(() => z.object({ epoch: z.string(), sequence: number }))
const place = lazyZodSchema(() =>
  z.object({
    sequence: number,
    observedAt: number,
    turnScope: AgentJournalTurnScopeSchema.optional()
  })
)
const pauseMarks = lazyZodSchema(() =>
  z.object({
    cleared: z
      .object({
        sequence: number,
        operationId: z.string(),
        messageIds: z.array(z.string()),
        lifted: z.literal(true).optional()
      })
      .optional(),
    latestStop: z
      .object({
        sequence: number,
        event: z.object({
          reason: z.string(),
          at: number,
          turnId: z.string().optional(),
          caller: z.string().optional()
        })
      })
      .nullable(),
    resumedSequence: number,
    reopenedSequence: number
  })
)
const card = lazyZodSchema(() =>
  z.object({
    messageId: z.string(),
    position: number,
    body: storedMessageBody,
    fingerprint: z.string(),
    state: z.enum(['waiting', 'dispatched', 'returned', 'withdrawn']),
    holdReason: z.string().nullable(),
    returnedReason: z.string().nullable(),
    returnedRejection: storedFailureFact.nullable(),
    consumedAs: z.string().nullable(),
    queuedAt: cursor.nullable(),
    options: AgentSessionExecutionOptionsSchema.optional(),
    optionsAgent: z.string().optional(),
    targetSelection: z
      .object({
        agent: z.string(),
        options: z.record(z.string(), z.string()).optional(),
        permissionMode: z.string().optional()
      })
      .optional()
  })
)
const receipt = lazyZodSchema(() =>
  z.object({
    clientMessageId: z.string(),
    providerItemId: z.string(),
    cursor,
    acceptedAt: number
  })
)
const entry = <V extends z.ZodType>(value: V) => z.tuple([z.string(), value])
// Set members are stored as [value, value], as a Set's entries() yields them.
const member = (value: z.ZodString) =>
  z.tuple([value, value]).refine(([key, stored]) => key === stored)

/** What format 1 stores, as declared; reads admit values only through their strict forms. */
export const outcomeFormat1Stored = {
  items: storedItem,
  itemFences: lazyZodSchema(() => entry(number)),
  itemExecutionOwners: lazyZodSchema(() => entry(number)),
  providerActivityAt: lazyZodSchema(() => z.tuple([number, number])),
  tombstones: lazyZodSchema(() => entry(number)),
  removedTurnIds: lazyZodSchema(() => member(z.string())),
  submissions: lazyZodSchema(() => entry(storedSubmission)),
  receipts: lazyZodSchema(() => entry(receipt)),
  aliases: lazyZodSchema(() => entry(z.string())),
  itemEchoes: lazyZodSchema(() =>
    z.union([z.tuple([z.string()]), z.tuple([z.string(), z.unknown()])])
  ),
  appliedSettlementIds: lazyZodSchema(() => member(z.string())),
  stoppedHistoryCarried: lazyZodSchema(() => entry(z.array(z.string()))),
  queuedHandOffPlaces: lazyZodSchema(() => entry(place)),
  normalizedHandOffs: lazyZodSchema(() => member(z.string())),
  'queue.cards': lazyZodSchema(() => entry(card))
}
export const outcomeFormat1StoredScalars = lazyZodSchema(() =>
  z.object({
    sessionId: z.string(),
    epoch: z.string(),
    lastSequence: z.number().int().nonnegative(),
    lastActivityAt: number,
    oldestSequence: number,
    highestFence: number,
    contextBoundary: z.number().int().safe().min(2).optional(),
    derivedTurnScope: z.string().nullable(),
    latestAcceptedTurnSequence: number,
    queuePauseMarks: pauseMarks,
    historyOrigin: z.object({ providerHandle: storedProviderHandle, raw: z.unknown() }).nullable(),
    queue: z.object({ revision: number })
  })
)

/** Keyed collections, in the order the golden fixture pins. */
const OUTCOME_FORMAT_1_COLLECTIONS = [
  'items',
  'itemFences',
  'itemExecutionOwners',
  'providerActivityAt',
  'tombstones',
  'removedTurnIds',
  'submissions',
  'receipts',
  'aliases',
  'itemEchoes',
  'appliedSettlementIds',
  'stoppedHistoryCarried',
  'queuedHandOffPlaces',
  'normalizedHandOffs',
  'queue.cards'
] as const satisfies readonly (keyof typeof outcomeFormat1Stored)[]

function checked<T>(schema: z.ZodType): z.ZodType<T> {
  // SAFETY: the strict schema admits only keys the type declares (checked at the end of this file);
  // decoding keeps the stored value as it is.
  const strict = strictStorage(schema)
  return lazyZodSchema(() => z.custom<T>((value) => strict.safeParse(value).success))
}

type State = JournalReducerState
type Stored<F> =
  F extends JournalKeyedMap<infer K, infer V>
    ? [K, V]
    : F extends JournalKeyedSet<infer T>
      ? [T, T]
      : never
type Cards = State['queue']['cards']
const s = outcomeFormat1Stored

/** Typed views of the stored schemas for decoding admitted records into reducer state. */
export const outcomeFormat1EntryParsers = {
  items: checked<AgentJournalRenderItem>(s.items),
  itemFences: checked<Stored<State['itemFences']>>(s.itemFences),
  itemExecutionOwners: checked<Stored<State['itemExecutionOwners']>>(s.itemExecutionOwners),
  providerActivityAt: checked<Stored<State['providerActivityAt']>>(s.providerActivityAt),
  tombstones: checked<Stored<State['tombstones']>>(s.tombstones),
  removedTurnIds: checked<Stored<State['removedTurnIds']>>(s.removedTurnIds),
  submissions: checked<Stored<State['submissions']>>(s.submissions),
  receipts: checked<Stored<State['receipts']>>(s.receipts),
  aliases: checked<Stored<State['aliases']>>(s.aliases),
  itemEchoes: checked<[string] | [string, unknown]>(s.itemEchoes),
  appliedSettlementIds: checked<Stored<State['appliedSettlementIds']>>(s.appliedSettlementIds),
  stoppedHistoryCarried: checked<Stored<State['stoppedHistoryCarried']>>(s.stoppedHistoryCarried),
  queuedHandOffPlaces: checked<Stored<State['queuedHandOffPlaces']>>(s.queuedHandOffPlaces),
  normalizedHandOffs: checked<Stored<State['normalizedHandOffs']>>(s.normalizedHandOffs),
  'queue.cards': checked<Stored<Cards>>(s['queue.cards'])
}
const p = outcomeFormat1EntryParsers
export function createOutcomeFormat1Fields() {
  const scalar = outcomeFormat1StoredScalars.shape
  return {
    ...scalar,
    items: z.array(p.items),
    itemFences: z.array(p.itemFences),
    itemExecutionOwners: z.array(p.itemExecutionOwners),
    providerActivityAt: z.array(p.providerActivityAt),
    tombstones: z.array(p.tombstones),
    removedTurnIds: z.array(p.removedTurnIds),
    submissions: z.array(p.submissions),
    receipts: z.array(p.receipts),
    aliases: z.array(p.aliases),
    itemEchoes: z.array(p.itemEchoes),
    appliedSettlementIds: z.array(p.appliedSettlementIds),
    queuePauseMarks: checked<State['queuePauseMarks']>(scalar.queuePauseMarks),
    stoppedHistoryCarried: z.array(p.stoppedHistoryCarried),
    queuedHandOffPlaces: z.array(p.queuedHandOffPlaces),
    normalizedHandOffs: z.array(p.normalizedHandOffs),
    queue: z.object({ revision: number, cards: z.array(p['queue.cards']) }),
    historyOrigin: checked<State['historyOrigin']>(scalar.historyOrigin)
  }
}

/** The scalars as a whole, strict: a chat with no input prefix holds every one. */
export const outcomeFormat1StrictScalars = strictStorage(outcomeFormat1StoredScalars)
const strictly = (schemas: Record<string, z.ZodType>) =>
  new Map(Object.entries(schemas).map(([field, schema]) => [field, strictStorage(schema)]))
let collectionsCache: Map<string, z.ZodType> | null = null
let scalarsCache: Map<string, z.ZodType> | null = null
const getCollections = (): Map<string, z.ZodType> =>
  (collectionsCache ??= strictly(outcomeFormat1Stored))
const getScalars = (): Map<string, z.ZodType> =>
  (scalarsCache ??= strictly(outcomeFormat1StoredScalars.shape))

/** A record's key and value as admission parsed and checked them; decoding takes them as they are. */
export type AdmittedOutcome = { readonly entryKey: unknown; readonly kept: unknown }

/** Admission: a field, scalar, key or union tag format 1 does not declare, at any depth, is a newer
 * writer's ('unknown'); content failing a declared type is damage and throws. An admitted value is
 * decoded as stored, never re-encoded through the schema, and never parsed or walked again. */
export function admitOutcomeFormat1(value: {
  field: string
  key: string
  json: string
  deleted: boolean
}): 'unknown' | AdmittedOutcome {
  const key: unknown = JSON.parse(value.key)
  const schema =
    value.field === '$'
      ? typeof key === 'string'
        ? getScalars().get(key)
        : undefined
      : getCollections().get(value.field)
  if (!schema) {
    return 'unknown'
  }
  if (value.field === '$' ? value.deleted : typeof key !== 'string' && typeof key !== 'number') {
    throw new Error('invalid journal outcome key')
  }
  if (value.deleted) {
    return value.json === 'null' ? { entryKey: key, kept: null } : 'unknown'
  }
  const kept: unknown = JSON.parse(value.json)
  const verdict = storageVerdict(schema, kept)
  if (verdict !== 'stored') {
    if (verdict === 'newer') {
      return 'unknown'
    }
    throw new Error('invalid journal outcome value')
  }
  const storedKey = value.field === '$' ? key : value.field === 'items' ? itemId(kept) : first(kept)
  if (storedKey !== key) {
    throw new Error('mismatched journal outcome key')
  }
  return { entryKey: key, kept }
}

function itemId(value: unknown): unknown {
  return typeof value === 'object' && value !== null && 'itemId' in value ? value.itemId : undefined
}

function first(value: unknown): unknown {
  return Array.isArray(value) ? value[0] : undefined
}

type Collection = (typeof OUTCOME_FORMAT_1_COLLECTIONS)[number]
type StoredIn<F> = F extends 'items'
  ? AgentJournalRenderItem
  : F extends 'queue.cards'
    ? [
        string,
        Omit<
          Cards extends JournalKeyedMap<string, infer V> ? V : never,
          | 'recovers'
          | 'deliveryMode'
          | 'unattended'
          | 'steerIntoTurnItemId'
          | 'steerWithRunningTurnOptions'
          | 'followsChatModel'
          | 'sentAt'
          | 'defaultTarget'
          | 'personPick'
        >
      ]
    : F extends keyof State
      ? Stored<State[F]>
      : never
type Marks = State['queuePauseMarks']
// Live Stop settlement is never stored.
// The cause split lives only in the domain database; importing these layouts writes their marks as held.
type StoredMarks = Omit<
  Marks,
  'latestStop' | 'manualStop' | 'heldSequence' | 'restartReleasedSequence'
> & {
  latestStop: { sequence: number; event: JournalStopEvent } | null
}
type Scalars = z.output<typeof outcomeFormat1StoredScalars>
export type OutcomeFormat1DeclaresEveryKey = [
  StorageDeclaresAll<
    {
      [F in Collection]: UndeclaredStorageKeys<
        StoredIn<F>,
        z.output<(typeof outcomeFormat1Stored)[F]>
      >
    }[Collection]
  >,
  StorageDeclaresAll<UndeclaredStorageKeys<StoredMarks, Scalars['queuePauseMarks']>>,
  StorageDeclaresAll<UndeclaredStorageKeys<JournalHistoryOrigin, Scalars['historyOrigin']>>
]
