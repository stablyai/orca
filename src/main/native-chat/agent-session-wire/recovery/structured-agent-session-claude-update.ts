import { restartNoteWriter } from './structured-agent-session-continuation-verdict'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionJournal } from '../../agent-session-journal/store/journal-store'
import { randomUUID } from 'node:crypto'
import { hasReachedAppVersion } from '#shared/app-lifecycle/identity/app-version'
import { createStructuredAgentSessionOperationId } from '#shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { structuredAgentSessionMessageSendMutation } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import type { AgentCliUpdateRunResult } from '#shared/agent-launch/installation/agent-cli-update'
import {
  continuationDeps,
  RestartContinuationSupersededError,
  startStructuredAgentSessionContinuation,
  type StructuredAgentSessionContinuationHost
} from './structured-agent-session-restart-continuation'

// Idle Stop writes no journal row. Concurrent presses share its cancellation boundary.
export const claudeUpdatePresses = new WeakMap<AgentSessionJournal, symbol>()

export async function continueAfterClaudeUpdate(
  host: StructuredAgentSessionContinuationHost,
  sessionId: string,
  available: () => boolean,
  update: Promise<AgentCliUpdateRunResult>,
  retry?: string
) {
  const journal = host.sessions.get(sessionId)?.journal
  if (!journal || !available()) {
    return
  }
  const press = claudeUpdatePresses.get(journal) ?? Symbol()
  claudeUpdatePresses.set(journal, press)
  const target = await journal.reads.claudeUpdate()
  if (!target || (retry && (target.turnItemId || retry !== target.submission.clientMessageId))) {
    return
  }
  const { submission, turnItemId, returnedCard: card, minimum } = target
  const result = await update
  if (!result.ok || !result.version || !hasReachedAppVersion(result.version, minimum)) {
    return
  }
  const admitting = () => {
    if (
      claudeUpdatePresses.get(journal) !== press ||
      host.sessions.get(sessionId)?.journal !== journal ||
      !available()
    ) {
      throw new RestartContinuationSupersededError()
    }
  }
  admitting()
  const beforeRun = async () => {
    admitting()
    const latest = await journal.reads.claudeUpdate()
    if (
      latest?.submission.clientMessageId !== submission.clientMessageId ||
      latest.turnItemId !== turnItemId
    ) {
      throw new RestartContinuationSupersededError()
    }
  }
  const clientOperationId = createStructuredAgentSessionOperationId(randomUUID, host.now())
  const send = (body: AgentJournalMessageItem) =>
    host.send({
      ...structuredAgentSessionMessageSendMutation({
        sessionId,
        clientOperationId,
        expectedRuntimeFence: host.conversationFence(sessionId),
        body,
        options: submission.options,
        targetSelection: submission.targetSelection,
        failedTurnContinuationOfTurnItemId: turnItemId
      }),
      continuation: true,
      admitting,
      beforeRun,
      ...(turnItemId ? {} : { personsMessage: true as const })
    })
  if (!turnItemId) {
    const body = card?.body ?? (await journal.reads.submissionBody(submission.clientMessageId))
    if (body && !body.from && !body.origin && !body.command) {
      // Admission takes the card in the same write, so a Send pressed on it cannot send it twice.
      const carriedCards = card && [{ messageId: card.messageId, fingerprint: card.fingerprint }]
      await send({ ...body, carriedCards })
    }
    return
  }
  const started = await startStructuredAgentSessionContinuation(
    {
      ...continuationDeps(host, async () => true),
      send: ({ body }) => send(body),
      note: restartNoteWriter(host, 'claude-update:'),
      liftRestartHold: async () => {}
    },
    sessionId,
    { claudeUpdate: true },
    clientOperationId
  )
  if ('verdict' in started) {
    await started.verdict()
  }
}
