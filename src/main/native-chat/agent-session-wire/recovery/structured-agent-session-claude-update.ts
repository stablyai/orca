import { track } from '../../../telemetry/client'
import { AGENT_SESSION_UPDATE_NOTES } from '#shared/agent-session/lifecycle/stopping/agent-session-restart-continuation'
import { agentSessionMessageSendsAgain } from '#shared/agent-session/failures/agent-session-refused-models'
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

// The refused message last counted, so presses from two devices count once.
const counted = new WeakMap<AgentSessionJournal, string>()

const count = (after_update: 'went_on' | 'could_not' | 'skipped'): void => {
  try {
    track('claude_added_model_refused', { after_update })
  } catch {
    // Telemetry never breaks the follow-up.
  }
}

export async function continueAfterClaudeUpdate(
  host: StructuredAgentSessionContinuationHost,
  sessionId: string,
  available: () => boolean,
  update: Promise<AgentCliUpdateRunResult>,
  retry?: string
) {
  const journal = host.sessions.get(sessionId)?.journal
  if (!journal) {
    return
  }
  const openAtPress = available()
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
      !openAtPress ||
      claudeUpdatePresses.get(journal) !== press ||
      host.sessions.get(sessionId)?.journal !== journal ||
      !available()
    ) {
      throw new RestartContinuationSupersededError()
    }
  }
  let asked = false
  const beforeRun = async () => {
    admitting()
    const latest = await journal.reads.claudeUpdate()
    if (
      latest?.submission.clientMessageId !== submission.clientMessageId ||
      latest.turnItemId !== turnItemId
    ) {
      throw new RestartContinuationSupersededError()
    }
    asked = true
    counted.set(journal, submission.clientMessageId)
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
  const goOn = async (): Promise<boolean | null> => {
    admitting()
    if (!turnItemId) {
      const body = card?.body ?? (await journal.reads.submissionBody(submission.clientMessageId))
      if (!body || !agentSessionMessageSendsAgain(body)) {
        return null
      }
      // Admission takes the card in the same write, so a Send pressed on it cannot send it twice.
      const carriedCards = card && [{ messageId: card.messageId, fingerprint: card.fingerprint }]
      return (await send({ ...body, carriedCards })).ok
    }
    const note = restartNoteWriter(host, 'claude-update:')
    const started = await startStructuredAgentSessionContinuation(
      {
        ...continuationDeps(host, async () => true),
        quietWhenStopped: true,
        send: ({ body }) => send(body),
        note: (id, text, ...rest) =>
          note(id, AGENT_SESSION_UPDATE_NOTES.get(text) ?? text, ...rest),
        liftRestartHold: async () => {}
      },
      sessionId,
      { claudeUpdate: true },
      clientOperationId
    )
    const outcome = 'verdict' in started ? await started.verdict() : started.done
    return outcome?.outcome === 'continued'
  }
  try {
    const wentOn = await goOn()
    count(wentOn === null ? 'skipped' : wentOn ? 'went_on' : 'could_not')
  } catch (error) {
    if (!(error instanceof RestartContinuationSupersededError)) {
      count('could_not')
    } else if (asked || counted.get(journal) !== submission.clientMessageId) {
      counted.set(journal, submission.clientMessageId)
      count('skipped')
    }
    throw error
  }
}
