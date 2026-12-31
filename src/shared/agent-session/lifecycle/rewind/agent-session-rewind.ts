import * as z from 'zod'
import { lazyZodSchema } from '../../../schema/lazy-zod-schema'
import {
  AgentJournalItemBodySchema,
  AgentJournalProducerLinkageFields,
  AgentJournalTurnScopeSchema
} from '../../journal/agent-session-journal-schemas'
import {
  agentJournalSubmissionKey,
  parseAgentJournalItemKey
} from '../../journal/agent-session-journal-item-key'
import { readAgentSessionFailureFact } from '../../failures/agent-session-failure'
import { isQueuedAgentJournalSubmission } from '../../requests/agent-session-queued-submission'
import { dispatchWasWithdrawn } from '../../requests/structured-agent-session-dispatch-rejection'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../journal/agent-session-journal-types'
import type { AgentSessionMutationEnvelope } from '../../agent-session-wire'

import type { AgentSessionRewindReason } from './agent-session-rewind-reasons'

export type AgentSessionRewindSupport =
  /** `portable`: the chat continues in a fresh agent session, so any of its own messages is a target. */
  (
    | { supported: true; portable?: true }
    | { supported: false; reason: AgentSessionRewindReason }
  ) & {
    /** Rows up to this sequence came along from another computer, so none is a target. */
    inheritedThrough?: number
  }
export type AgentSessionRewindCheckpointUnavailableReason =
  | 'no-checkpoint'
  | 'non-git'
  | 'checkpoint-unavailable'
  | 'folder-changed'
  | 'folder-unverified'
  | 'workspace-busy'
  | 'capture-failed'
  | 'unsupported'

export type AgentSessionRewindCheckpointAvailability =
  | { canRestoreFiles: true }
  | { canRestoreFiles: false; reason: AgentSessionRewindCheckpointUnavailableReason }

export type AgentSessionRewindParams = {
  envelope: AgentSessionMutationEnvelope
  itemId: string
  expectedEpoch: string
  /** Only sent to hosts advertising agent-session.rewind-files.v1. */
  restoreFiles?: boolean
}
/** A restore that stopped midway and couldn't be put back; the backup is the only copy of what it replaced. */
export type AgentSessionRewindPartlyRestored = { folder: string; backupDir: string }
export type AgentSessionRewindResult = {
  itemId: string
  epoch: string
  sequence?: number
  filesRestored?: boolean
  /** The restore kept untracked files because it could not tell whether they predate the message. */
  filesKeptOfUnknownAge?: boolean
  filesRollbackIncomplete?: boolean
  filesPartlyRestored?: AgentSessionRewindPartlyRestored
}

const Key = lazyZodSchema(() => z.string().min(1).max(4096))
export const AgentSessionRewindRecordSchema = lazyZodSchema(() =>
  z.object({
    operationId: Key,
    callerKey: Key,
    itemId: Key,
    providerItemId: Key.optional(),
    expectedEpoch: Key,
    restoreFiles: z.boolean().optional(),
    filesRestored: z.boolean().optional(),
    filesKeptOfUnknownAge: z.boolean().optional(),
    filesRollbackIncomplete: z.boolean().optional(),
    filesPartlyRestored: z.object({ folder: z.string(), backupDir: z.string() }).optional(),
    contextClearOperationId: Key.optional(),
    contextClearSequence: z.number().int().positive().optional(),
    phase: z.enum(['prepared', 'provider-succeeded', 'completed', 'refused']),
    epoch: Key.optional(),
    sequence: z.number().int().nonnegative().optional(),
    /** Written by older builds only, as is `retained`: rewind now derives both from the journal. */
    hydrationVerified: z.boolean().optional(),
    // A provider that rewinds by forking: the session the chat continues in, copied from `sourceSessionId`
    // through `throughEntryId` (absent: nothing kept). Older records defer the copy to launch.
    providerFork: z
      .object({
        sessionId: Key,
        sourceSessionId: Key,
        throughEntryId: Key.optional(),
        materialized: z.boolean().optional(),
        resumeCursor: Key.optional(),
        coverage: z.array(Key).optional(),
        // The chat's session when it was rewound; a later head means the fork no longer applies.
        replacesSessionId: Key
      })
      .optional(),
    // The chat continues in a fresh agent session handed the kept history; the old one is never resumed.
    portable: z.literal(true).optional(),
    // Target and suffix never reached the provider; cut only the journal and keep the provider handle.
    journalOnly: z.literal(true).optional(),
    // Journal tail sequence observed when a journalOnly rewind was prepared; stale tails refuse recovery.
    journalOnlyTailSequence: z.number().int().nonnegative().optional(),
    providerRevert: z
      .object({
        threadId: Key,
        beforeTurnId: Key,
        keptTurnId: Key.nullable()
      })
      .optional(),
    reason: z.string().min(1).max(512).optional(),
    retained: z
      .array(
        z.object({
          itemId: Key.refine((key) => parseAgentJournalItemKey(key) !== null),
          body: AgentJournalItemBodySchema,
          observedAt: z.number().finite(),
          // Absent on records written before rows stated them: the rebuild then places the row by position.
          turnScope: AgentJournalTurnScopeSchema.optional(),
          // The row's execution provenance, carried into the rebuilt epoch. Absent on records written
          // before rows carried it.
          ownerFence: z.number().int().nonnegative().optional(),
          // The run executing a reusable child's row, kept apart from `ownerFence`. Absent on records
          // written before rows carried it.
          executionOwner: z.number().int().nonnegative().optional(),
          ...AgentJournalProducerLinkageFields
        })
      )
      .max(10_000)
      .optional()
  })
)
export type AgentSessionRewindRecord = z.infer<typeof AgentSessionRewindRecordSchema>
export type AgentSessionRewindFork = NonNullable<AgentSessionRewindRecord['providerFork']>

const REWIND_CONTEXT = 'rewind:'
/** The provider context a portable rewind starts (a later /clear or switch replaces it), and back. */
export const portableRewindContextId = (operationId: string) => REWIND_CONTEXT + operationId
export const portableRewindOfContext = (contextId: string | undefined) =>
  contextId?.startsWith(REWIND_CONTEXT) ? contextId.slice(REWIND_CONTEXT.length) : undefined

// Accepted messages keep Orca's key until a rewind rebuilds the epoch with provider keys.
export function savedRewindKeys(submissions: readonly AgentJournalSubmission[]) {
  const providerKeys = new Map<string, string>()
  const omitted = new Set<string>()
  for (const submission of submissions) {
    const key = agentJournalSubmissionKey(submission.clientMessageId)
    providerKeys.set(key, key)
    if (isQueuedAgentJournalSubmission(submission) || submission.dispatchState === 'rejected') {
      omitted.add(key)
    } else if (submission.dispatchState === 'accepted' && submission.providerItemId) {
      providerKeys.set(key, submission.providerItemId)
    }
  }
  const providerKey = (itemId: string) => providerKeys.get(itemId) ?? itemId
  return {
    providerKey,
    omitted,
    hasSubmission: (itemId: string) => providerKeys.has(itemId),
    nativeIdentity: (itemId: string) => {
      const key = parseAgentJournalItemKey(providerKey(itemId))
      return key?.provider === 'claude' || key?.provider === 'codex' || key?.provider === 'zcode'
        ? key
        : null
    }
  }
}

/** Non-queued rejected submission proven never to have reached the provider. */
export function isProvenUnwrittenRewindSubmission(submission: AgentJournalSubmission): boolean {
  return (
    submission.queuedMessageId === undefined &&
    submission.keptAsQueuedMessageId === undefined &&
    !isQueuedAgentJournalSubmission(submission) &&
    submission.dispatchState === 'rejected' &&
    submission.providerItemId == null &&
    !submission.answeredInTurn &&
    readAgentSessionFailureFact(submission.rejection)?.neverReachedAgent === true
  )
}

/** Pre-start manually withdrawn submission eligible for journal-only rewind (or portable fallback). */
export function isPreStartWithdrawnRewindSubmission(submission: AgentJournalSubmission): boolean {
  return isProvenUnwrittenRewindSubmission(submission) && dispatchWasWithdrawn(submission)
}

/** Rewind whole turns only: mid-turn sends have different provider/journal order. Read turnOpener from the turn record, matching restored-history scope. */
export function isAgentSessionRewindTarget(
  item: Pick<AgentJournalRenderItem, 'itemId' | 'body' | 'turnScope'>,
  turnOpener: (turnItemId: string) => string | undefined
): boolean {
  // An automation's run was Orca's send, not the person's turn to take back; refused for every client.
  if (
    item.body.kind !== 'message' ||
    item.body.role !== 'user' ||
    item.body.origin === 'automation-run'
  ) {
    return false
  }
  return (
    item.turnScope?.kind !== 'unknown' &&
    (item.turnScope?.kind !== 'turn' || turnOpener(item.turnScope.turnItemId) === item.itemId)
  )
}

/** Apply the owed fork while the head is the rewound session or its unwritten fork. Include prepared recovery so early launch cannot resume the old conversation. */
export function pendingAgentSessionRewindFork(
  rewind: AgentSessionRewindRecord | undefined,
  headNativeId: string | undefined
): AgentSessionRewindFork | null {
  const fork = rewind?.providerFork
  if (!fork || rewind.phase === 'refused') {
    return null
  }
  return headNativeId === fork.replacesSessionId || headNativeId === fork.sessionId ? fork : null
}
export const isAgentSessionRewindRecord = (value: unknown): value is AgentSessionRewindRecord =>
  AgentSessionRewindRecordSchema.safeParse(value).success

export function isAgentSessionRewindResult(value: unknown): value is AgentSessionRewindResult {
  if (!value || typeof value !== 'object') {
    return false
  }
  const result = value as Partial<AgentSessionRewindResult>
  return typeof result.itemId === 'string' && typeof result.epoch === 'string'
}
