// Durable journal lookup and delivery classification for fresh-context routine item check-backs.
import type { AgentJournalSubmission } from '#shared/agent-session/journal/agent-session-journal-types'
import { isQueuedAgentJournalSubmission } from '#shared/agent-session/requests/agent-session-queued-submission'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'

const FRESH_WAKE_HANDOVER_WAIT_MS = 30_000

type FreshWakeSubmission = Pick<
  AgentJournalSubmission,
  'dispatchState' | 'handoverRecorded' | 'handedOverAt' | 'answeredInTurn' | 'rejection'
>
type FreshWakeSubmissionLookup =
  | { kind: 'found'; submission: FreshWakeSubmission }
  | { kind: 'missing' }
  | { kind: 'unreadable' }
export type ReadFreshWakeSubmission = (
  sessionId: string,
  messageId: string
) => Promise<FreshWakeSubmissionLookup>
export type WaitFreshWakeHandover = (
  sessionId: string,
  messageId: string,
  signal: AbortSignal
) => Promise<FreshWakeSubmissionLookup>

/** Classifies a fresh check-back's opening submission: retry only when non-delivery is proven. */
export function classifyFreshWakeSubmission(
  lookup: FreshWakeSubmissionLookup,
  { fromPriorProcess }: { fromPriorProcess: boolean }
): 'sent' | 'retry' | 'pending' {
  if (lookup.kind === 'missing') {
    return 'retry'
  }
  if (lookup.kind === 'unreadable') {
    return 'sent'
  }
  const { submission } = lookup
  if (submission.dispatchState === 'rejected' && !submission.answeredInTurn) {
    return 'retry'
  }
  if (isQueuedAgentJournalSubmission(submission)) {
    // Restart never hands over an opening prompt left queued by an earlier process.
    return fromPriorProcess ? 'retry' : 'pending'
  }
  return 'sent'
}

export async function readDefaultFreshWakeSubmission(
  runtime: OrcaRuntimeService,
  sessionId: string,
  messageId: string
): Promise<FreshWakeSubmissionLookup> {
  try {
    await runtime.parts.chatHost.ensureStructuredAgentSessionHost()
  } catch {
    return { kind: 'unreadable' }
  }
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return { kind: 'unreadable' }
  }
  const known =
    host.deps.store.getConversation(sessionId) !== undefined ||
    readAgentSessionRecordStore()?.getRecord(sessionId) !== undefined
  if (!known) {
    return { kind: 'missing' }
  }
  try {
    const submission = await host.readJournal(sessionId, (reads) => reads.submission(messageId))
    return submission ? { kind: 'found', submission } : { kind: 'missing' }
  } catch {
    return { kind: 'unreadable' }
  }
}

export async function waitDefaultFreshWakeHandover(
  sessionId: string,
  messageId: string,
  readSubmission: ReadFreshWakeSubmission,
  signal: AbortSignal
): Promise<FreshWakeSubmissionLookup> {
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return readSubmission(sessionId, messageId)
  }
  try {
    const settled = await host.waitForSendSettlement(sessionId, messageId, {
      until: 'handed-over',
      budgetMs: FRESH_WAKE_HANDOVER_WAIT_MS,
      signal
    })
    if (settled && 'submission' in settled.value) {
      return { kind: 'found', submission: settled.value.submission }
    }
  } catch {
    // Fall back to reading the durable journal submission state unless cancelled.
    if (signal.aborted) {
      return { kind: 'found', submission: { dispatchState: 'pending', handoverRecorded: true } }
    }
  }
  return readSubmission(sessionId, messageId)
}
