import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { buildAgentSessionContinuationPrompt } from '../../../shared/agent-session/conversation-context/agent-session-continuation'
import { BoundedMap } from '../../../shared/collections/bounded-map'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_SESSION_TURN_NOTICE_PRESENTATION } from '../../../shared/agent-session/journal/agent-session-turn-notice'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalPlainStatusItem
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import { refusedBeforeWrite } from '../../../shared/agent-session/lifecycle/stopping/agent-session-stopped-history'
import type { AgentSessionJournal } from '../agent-session-journal/journal-store'
import { writeContinuationContext } from './recovery/structured-agent-session-continuation-context'
import { formatAgentTypeLabel } from '../../../shared/agent-status/presentation/agent-type-label'

export function replacementOwingCatchUp(record: AgentSessionRecord | null | undefined) {
  const chain = record?.providerHandleChain
  const head = chain?.at(-1)
  if (head?.handle.agent !== 'antigravity' || head.handle.transport !== 'acp') {
    return undefined
  }
  // A retry after restart can add a resume link before the first message reaches the replacement.
  const created = chain?.findLast(({ origin }) => origin !== 'resumed')
  return created?.origin === 'created' &&
    (created.replaces?.reason === 'backend-changed' ||
      created.replaces?.reason === 'poisoned' ||
      created.replaces?.reason === 'restore-failed-catch-up')
    ? created
    : undefined
}

/** A fresh agent session still owed the chat's kept history: Antigravity's replacement of a lost
 *  conversation, or the session a portable rewind or fork continues in. `linkId` names the receipt;
 *  `beforeFence` absent carries everything before the send. `announce` names the agent in a notice. */
export function owedHistoryCatchUp(
  record: AgentSessionRecord | null | undefined
): { linkId: string; beforeFence?: number; announce?: string } | undefined {
  const replacement = replacementOwingCatchUp(record)
  if (replacement) {
    return { linkId: replacement.linkId, beforeFence: replacement.mintedAtFence }
  }
  const announce = record ? formatAgentTypeLabel(record.provider) : undefined
  if (record?.rewind?.phase === 'completed' && record.rewind.portable) {
    return { linkId: `rewind-${record.rewind.operationId}`, announce }
  }
  return record?.forkedFrom?.portable ? { linkId: `fork-${record.sessionId}`, announce } : undefined
}

type CatchUp = {
  sessionId: string
  linkId: string
  clientMessageId: string
  /** Null with nothing carried: no history to hand over, or a failed read. */
  text: string | null
  announce?: string
  failed?: true
}

const MAX_CATCH_UP_BYTES = 16 * 1024 * 1024
const MAX_CATCH_UP_FAILURES = 3
const MAX_TRACKED_FAILED_LINKS = 1_024
const CATCH_UP_SKIPPED_WARNING_TEXT =
  'Earlier messages could not be included right now. Restart Orca to retry loading them.'

export function createReplacementCatchUpFailureTracker(): BoundedMap<string, number> {
  return new BoundedMap<string, number>({ maxEntries: MAX_TRACKED_FAILED_LINKS })
}

// Per-app-run retry cap: reset on restart so transient reader failures never disable catch-up permanently.
const inMemoryFailedAttempts = createReplacementCatchUpFailureTracker()

function failureKey(sessionId: string, clientMessageId: string): string {
  return `${sessionId}:${clientMessageId}`
}

export async function readReplacementCatchUp(
  journal: Pick<AgentSessionJournal, 'reads' | 'stateDirectory'>,
  input: {
    sessionId: string
    wslDistro: string | null
    linkId: string
    beforeFence: number
    submissionId: string
    announce?: string
    signal?: AbortSignal
  },
  failedAttempts: BoundedMap<string, number> = inMemoryFailedAttempts
): Promise<CatchUp | null> {
  if (input.signal?.aborted) {
    return null
  }
  const clientMessageId = `history-catch-up:${input.linkId}`
  const key = failureKey(input.sessionId, clientMessageId)
  if ((failedAttempts.get(key) ?? 0) >= MAX_CATCH_UP_FAILURES) {
    return null
  }
  try {
    const receipt = await journal.reads.itemBody(agentJournalSubmissionKey(clientMessageId))
    if (input.signal?.aborted) {
      return null
    }
    if (
      receipt?.kind === 'status' &&
      'readWith' in receipt &&
      typeof receipt.readWith === 'string'
    ) {
      const previous = await journal.reads.submission(receipt.readWith)
      if (input.signal?.aborted) {
        return null
      }
      if (!previous || !refusedBeforeWrite(previous)) {
        failedAttempts.delete(key)
        return null
      }
    }
    const context = await journal.reads.continuationContext(
      {
        beforeFence: input.beforeFence,
        excludeSubmission: input.submissionId,
        maxReplyBytes: MAX_CATCH_UP_BYTES
      },
      input.signal
    )
    if (input.signal?.aborted) {
      return null
    }
    // Nothing kept: the receipt alone settles it, so later turns are never handed back to the agent.
    if (context.items.length === 0) {
      return { sessionId: input.sessionId, linkId: input.linkId, clientMessageId, text: null }
    }
    const snapshot = await writeContinuationContext({
      context,
      journal,
      sessionId: input.sessionId,
      wslDistro: input.wslDistro,
      allowExcerpt: true,
      maxSnapshotBytes: MAX_CATCH_UP_BYTES,
      signal: input.signal
    })
    if (snapshot.status !== 'current') {
      return null
    }
    return {
      sessionId: input.sessionId,
      linkId: input.linkId,
      clientMessageId,
      ...(input.announce ? { announce: input.announce } : {}),
      text: buildAgentSessionContinuationPrompt(
        {
          capturedText: snapshot.capturedText ?? '',
          transcriptPath: snapshot.transcriptPath,
          ...(snapshot.truncated ? { transcriptTruncated: true } : {}),
          sourceAgent: null,
          sourceKind: 'chat'
        },
        'focused',
        true
      )
    }
  } catch {
    return input.signal?.aborted
      ? null
      : {
          sessionId: input.sessionId,
          linkId: input.linkId,
          clientMessageId,
          text: null,
          failed: true
        }
  }
}

export async function markReplacementCaughtUp(
  journal: Pick<AgentSessionJournal, 'appendItem'>,
  catchUp: CatchUp,
  readWith: string,
  fence: number,
  failedAttempts: BoundedMap<string, number> = inMemoryFailedAttempts
): Promise<void> {
  const key = failureKey(catchUp.sessionId, catchUp.clientMessageId)
  if (catchUp.failed) {
    const attempts = (failedAttempts.get(key) ?? 0) + 1
    failedAttempts.set(key, attempts)
    if (attempts === MAX_CATCH_UP_FAILURES) {
      const warning: AgentJournalPlainStatusItem = {
        kind: 'status',
        tone: 'warning',
        presentation: AGENT_SESSION_TURN_NOTICE_PRESENTATION,
        text: CATCH_UP_SKIPPED_WARNING_TEXT
      }
      await journal
        .appendItem(
          { provider: 'orca', clientMessageId: `history-catch-up-skipped:${catchUp.linkId}` },
          warning,
          { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
        )
        .catch(() => undefined)
    }
    return
  }
  failedAttempts.delete(key)
  const body: AgentJournalPlainStatusItem & { readWith: string } =
    catchUp.announce && catchUp.text
      ? {
          kind: 'status',
          tone: 'notice',
          presentation: AGENT_SESSION_TURN_NOTICE_PRESENTATION,
          text: `${catchUp.announce} got the earlier conversation as context.`,
          readWith
        }
      : { kind: 'status', text: '', presentation: 'history-catch-up', readWith }
  await journal.appendItem({ provider: 'orca', clientMessageId: catchUp.clientMessageId }, body, {
    fence,
    turnScope: AGENT_JOURNAL_THREAD_SCOPE
  })
}
