import { formatAgentSessionHandoffState } from '#shared/native-chat/transcript/agent-session-handoff-state'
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
import type { AgentSessionJournal } from '../agent-session-journal/store/journal-store'
import type { JournalContinuationContext } from '../agent-session-journal/journal-reads'
import { writeContinuationContext } from './recovery/structured-agent-session-continuation-context'
import { formatAgentTypeLabel } from '../../../shared/agent-status/presentation/agent-type-label'
import { portableRewindOfContext } from '../../../shared/agent-session/lifecycle/rewind/agent-session-rewind'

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
      created.replaces?.reason === 'mcp-servers-changed' ||
      created.replaces?.reason === 'poisoned' ||
      created.replaces?.reason === 'restore-failed-catch-up')
    ? created
    : undefined
}

/** A fresh session owed the chat's kept history: Antigravity's replacement of a lost one, or one a
 *  portable rewind or fork continues in, which gets everything before the send and a visible notice. */
export function owedHistoryCatchUp(
  record: AgentSessionRecord | null | undefined
): { linkId: string; beforeFence?: number; announce?: string } | undefined {
  const replacement = replacementOwingCatchUp(record)
  if (replacement) {
    return { linkId: replacement.linkId, beforeFence: replacement.mintedAtFence }
  }
  // Owed by the context itself: a later /clear or harness switch replaces it, a refused rewind does not.
  const context = record?.providerContextBoundary?.operationId
  const rewound = portableRewindOfContext(context)
  const linkId = rewound
    ? `rewind-${rewound}`
    : record?.movedFrom && context === undefined
      ? `move-${record.sessionId}`
      : record?.forkedFrom?.portable && context === undefined
        ? `fork-${record.sessionId}`
        : undefined
  return record && linkId ? { linkId, announce: formatAgentTypeLabel(record.provider) } : undefined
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

// Catch-ups whose carrier settled (accepted, or refused after a write); both are final, so no more reads.
const deliveredCatchUps = new BoundedMap<string, true>({ maxEntries: MAX_TRACKED_FAILED_LINKS })

/** Leaves out messages sent after the one carrying the history: each reaches the agent itself. */
function withoutLaterSends(context: JournalContinuationContext): JournalContinuationContext {
  const later = new Set(
    context.submissions
      .filter((submission) => submission.dispatchState === 'pending')
      .map((submission) => agentJournalSubmissionKey(submission.clientMessageId))
  )
  if (!context.items.some((item) => later.has(item.itemId))) {
    return context
  }
  const indexes = new Map<number, number>()
  const items = context.items.filter((item, index) => {
    if (later.has(item.itemId)) {
      return false
    }
    indexes.set(index, indexes.size)
    return true
  })
  const continued = context.continued.flatMap((part) => {
    const index = indexes.get(part.index)
    return index === undefined ? [] : [{ ...part, index }]
  })
  return { ...context, items, continued }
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
  if ((failedAttempts.get(key) ?? 0) >= MAX_CATCH_UP_FAILURES || deliveredCatchUps.get(key)) {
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
        if (!previous || ['accepted', 'rejected'].includes(previous.dispatchState)) {
          deliveredCatchUps.set(key, true)
        }
        return null
      }
    }
    const read = await journal.reads.continuationContext(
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
    const context = withoutLaterSends(read)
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
    const catchUp = {
      sessionId: input.sessionId,
      linkId: input.linkId,
      clientMessageId,
      announce: input.announce,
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
    if (input.linkId.startsWith('move-')) {
      catchUp.text = [
        'This chat moved to this computer. Work in the new folder. Ignored files stayed behind.',
        formatAgentSessionHandoffState({
          goal: (await journal.reads.threadGoalSource()).goal,
          messages: []
        }),
        catchUp.text
      ]
        .filter(Boolean)
        .join('\n')
    }
    return catchUp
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
