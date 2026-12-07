import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import {
  AgentJournalProducerLinkageFields,
  AgentJournalTurnScopeSchema
} from '../../../../shared/agent-session/journal/agent-session-journal-schemas'
import type { JournalRow } from './journal-row-schema'
import {
  storedFailureFact,
  storedItemBody,
  storedMessageBody,
  storedProviderHandle
} from './journal-storage-schema'
import {
  storageVerdict,
  strictStorage,
  type StorageDeclaresAll,
  type UndeclaredStorageKeys
} from './journal-storage-strict'

// Every key an input row may hold. Only builds before outcome records wrote input rows, so a key
// this build does not declare is refused before main's reader normalizes it away; values keep
// main's checks (scalars here are unchecked), and execution options keep their legacy meaning of
// ignoring keys this build does not use.

const value = lazyZodSchema(() => z.unknown().optional())
const createEnvelope = () => ({
  v: value,
  epoch: value,
  seq: value,
  fence: value,
  ts: value,
  recovered: value,
  turnScope: AgentJournalTurnScopeSchema.optional(),
  ...AgentJournalProducerLinkageFields
})
const provenance = { ownerFence: value, executionOwner: value, echoOf: value }
const legacyOptions = lazyZodSchema(() => z.record(z.string(), z.unknown()).optional())
const accountHome = lazyZodSchema(() =>
  z.union([
    z.object({ variable: value, path: value }),
    z.object({
      kind: z.literal('opencode'),
      locator: z.discriminatedUnion('kind', [
        z.object({ kind: z.literal('managed'), managedProfileId: value }),
        z.object({ kind: z.literal('unmanaged') })
      ])
    })
  ])
)
const targetSelection = lazyZodSchema(() =>
  z.object({
    agent: value,
    options: legacyOptions,
    permissionMode: value,
    accountHome: accountHome.optional()
  })
)

const createItemMutation = () => ({
  kind: z.literal('item'),
  itemId: value,
  revision: value,
  body: storedItemBody,
  turnScope: AgentJournalTurnScopeSchema.optional(),
  observedAt: value,
  ...provenance,
  ...AgentJournalProducerLinkageFields
})
const createTombstoneMutation = () => ({
  kind: z.literal('tombstone'),
  itemId: value,
  revision: value
})

const queuedChange = lazyZodSchema(() =>
  z.object({
    op: z.literal('queued'),
    body: storedMessageBody,
    position: value,
    queuedAt: z.object({ epoch: value, sequence: value }).nullable(),
    holdReason: value,
    options: legacyOptions,
    targetSelection: targetSelection.optional(),
    attempt: value,
    deliveryMode: value,
    unattended: value,
    returned: z.object({ reason: value, rejection: storedFailureFact.optional() }).optional()
  })
)
const createOtherQueueChanges = () =>
  [
    z.object({ op: z.literal('edited'), body: storedMessageBody }),
    z.object({ op: z.literal('moved'), position: value }),
    z.object({ op: z.literal('held'), holdReason: value }),
    z.object({ op: z.literal('withdrawn') })
  ] as const
const queueChange = lazyZodSchema(() =>
  z.discriminatedUnion('op', [queuedChange, ...createOtherQueueChanges()])
)
const sourceQueueChange = lazyZodSchema(() =>
  z.discriminatedUnion('op', [
    queuedChange.extend({ recovers: z.string().optional() }),
    ...createOtherQueueChanges()
  ])
)

const createCommonRows = () => {
  const envelope = createEnvelope()
  return [
    z.object({
      ...envelope,
      kind: z.literal('epoch'),
      inputOrderLineage: value,
      reason: value,
      providerHandle: storedProviderHandle,
      historyOrigin: value
    }),
    z.object({
      ...envelope,
      ...provenance,
      kind: z.literal('item'),
      itemId: value,
      revision: value,
      body: storedItemBody
    }),
    z.object({
      ...envelope,
      kind: z.literal('tombstone'),
      itemId: value,
      revision: value,
      stopEvent: z.object({ reason: value, turnId: value, at: value, caller: value }).optional(),
      queueResume: value,
      queueReopen: value,
      queueReopenSince: value,
      queueClear: z
        .object({ operationId: value, messageIds: z.array(value), lifted: value })
        .optional(),
      retireSubmission: value
    }),
    z.object({
      ...envelope,
      kind: z.literal('submission'),
      inputOrderContext: value,
      clientMessageId: value,
      payloadFingerprint: value,
      providerHandle: storedProviderHandle,
      body: storedMessageBody,
      handoverRecorded: value,
      queuedMessageId: value,
      origin: value,
      usageLimitContinuation: z
        .object({ turnItemId: value, resetsAt: value, resetFromSwitch: value })
        .optional(),
      source: z.object({ kind: value }).optional(),
      options: legacyOptions,
      targetSelection: targetSelection.optional()
    }),
    z.object({
      ...envelope,
      kind: z.literal('dispatch'),
      clientMessageId: value,
      state: value,
      providerItemId: value,
      reason: value,
      carries: z.array(value).optional(),
      rejection: storedFailureFact.optional(),
      keptAsQueuedMessageId: value,
      answeredInTurn: z.object({ turnItemId: value, via: value }).nullable().optional()
    }),
    z.object({
      ...envelope,
      kind: z.literal('lifecycle-batch'),
      settlementId: value,
      mutations: z.array(
        z.discriminatedUnion('kind', [
          z.object(createItemMutation()),
          z.object(createTombstoneMutation())
        ])
      )
    })
  ] as const
}
const storedRow = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    ...createCommonRows(),
    z.object({
      ...createEnvelope(),
      kind: z.literal('queue'),
      messageId: value,
      change: queueChange
    })
  ])
)
let strictRowCache: z.ZodType | null = null
const getStrictRow = (): z.ZodType => (strictRowCache ??= strictStorage(storedRow))
const sourceRowDeclaration = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    ...createCommonRows(),
    z.object({
      ...createEnvelope(),
      kind: z.literal('queue'),
      messageId: value,
      change: sourceQueueChange
    })
  ])
)
let sourceRowCache: z.ZodType | null = null
const getSourceRow = (): z.ZodType => (sourceRowCache ??= strictStorage(sourceRowDeclaration))

/** True when an input row holds a key or union tag this build does not declare; main's reader
 * judges every value. */
export function journalRowDeclaresMore(row: unknown, sourceAnnotations = false): boolean {
  return storageVerdict(sourceAnnotations ? getSourceRow() : getStrictRow(), row) === 'newer'
}

export type JournalRowsAreDeclared = StorageDeclaresAll<
  UndeclaredStorageKeys<JournalRow, z.output<typeof sourceRowDeclaration>>
>
