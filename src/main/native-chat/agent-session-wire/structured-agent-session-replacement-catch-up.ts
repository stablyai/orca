import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { buildAgentSessionContinuationPrompt } from '../../../shared/agent-session/conversation-context/agent-session-continuation'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalPlainStatusItem
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import { refusedBeforeWrite } from '../../../shared/agent-session/lifecycle/stopping/agent-session-stopped-history'
import type { AgentSessionJournal } from '../agent-session-journal/journal-store'
import { writeContinuationContext } from './recovery/structured-agent-session-continuation-context'

export function replacementOwingCatchUp(record: AgentSessionRecord | null | undefined) {
  const chain = record?.providerHandleChain
  const head = chain?.at(-1)
  if (head?.handle.agent !== 'antigravity' || head.handle.transport !== 'acp') {
    return undefined
  }
  // A retry after restart can add a resume link before the first message reaches the replacement.
  const created = chain?.findLast(({ origin }) => origin !== 'resumed')
  return created?.origin === 'created' &&
    (created.replaces?.reason === 'backend-changed' || created.replaces?.reason === 'poisoned')
    ? created
    : undefined
}

type CatchUp = { clientMessageId: string; text: string | null }

const MAX_CATCH_UP_BYTES = 16 * 1024 * 1024

export async function readReplacementCatchUp(
  journal: Pick<AgentSessionJournal, 'reads' | 'stateDirectory'>,
  input: {
    sessionId: string
    wslDistro: string | null
    linkId: string
    beforeFence: number
    submissionId: string
    signal?: AbortSignal
  }
): Promise<CatchUp | null> {
  if (input.signal?.aborted) {
    return null
  }
  const clientMessageId = `history-catch-up:${input.linkId}`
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
      clientMessageId,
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
    return input.signal?.aborted ? null : { clientMessageId, text: null }
  }
}

export async function markReplacementCaughtUp(
  journal: Pick<AgentSessionJournal, 'appendItem'>,
  catchUp: CatchUp,
  readWith: string,
  fence: number
): Promise<void> {
  const body: AgentJournalPlainStatusItem & { readWith: string } = {
    kind: 'status',
    text: '',
    presentation: 'history-catch-up',
    readWith
  }
  await journal.appendItem({ provider: 'orca', clientMessageId: catchUp.clientMessageId }, body, {
    fence,
    turnScope: AGENT_JOURNAL_THREAD_SCOPE
  })
}
