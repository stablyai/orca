import { restartNoteWriter } from './structured-agent-session-continuation-verdict'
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
  if (!target) {
    return
  }
  const { submission, turnItemId, minimum } = target
  if (retry && (turnItemId || retry !== submission.clientMessageId)) {
    return
  }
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
  const current = async () => {
    admitting()
    const latest = await journal.reads.claudeUpdate()
    return (
      latest?.submission.clientMessageId === submission.clientMessageId &&
      latest.turnItemId === turnItemId
    )
  }
  const clientOperationId = createStructuredAgentSessionOperationId(randomUUID, host.now())
  const send = (body: Parameters<typeof host.send>[0]['body']) =>
    structuredAgentSessionMessageSendMutation({
      sessionId,
      clientOperationId,
      expectedRuntimeFence: host.conversationFence(sessionId),
      body,
      options: submission.options,
      targetSelection: submission.targetSelection,
      failedTurnContinuationOfTurnItemId: turnItemId
    })
  const deps = continuationDeps(
    {
      ...host,
      send: (input) =>
        host.send({
          ...input,
          admitting,
          ...(turnItemId ? send(input.body) : { personsMessage: true as const })
        })
    },
    current
  )
  if (!turnItemId) {
    const body = await journal.reads.submissionBody(submission.clientMessageId)
    if (body && !body.from && !body.origin && !body.command) {
      await deps.send(send(body))
    }
    return
  }
  deps.note = restartNoteWriter(host, 'claude-update:')
  deps.liftRestartHold = async () => {}
  const started = await startStructuredAgentSessionContinuation(
    deps,
    sessionId,
    { claudeUpdate: true },
    clientOperationId
  )
  if ('verdict' in started) {
    await started.verdict()
  }
}
