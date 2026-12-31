import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { computeAgentSessionPayloadFingerprint } from '../../../../shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import { agentJournalSubmissionKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { readAgentJournalTurn } from '../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { structuredAgentTurnAnchors } from '../../../../shared/native-chat/transcript/turns/native-chat-turn-membership'
import {
  latestStructuredAgentSessionRequest,
  latestStructuredAgentSessionUserItem
} from '../../../../shared/agent-session/requests/structured-agent-session-latest-request'
import { codexTransientTurnError } from '../../../codex/app-server/codex-transient-turn-error'
import type { JournalOperationWindowAnchors } from '../../agent-session-journal/operation-window/journal-domain-operation-window'
import type { StructuredAgentSessionHost } from '../host/structured-agent-session-host'
import type { StructuredAgentSessionHostSession } from '../host/structured-agent-session-host-types'
import { StructuredAgentSessionTransientRecovery } from './structured-agent-session-transient-recovery'
import type { StructuredAgentSessionAttachContext } from '../acquisition/structured-agent-session-attach-context'
import { structuredAgentSessionMutationDelegates } from '../host/structured-agent-session-host-mutation-wiring'
import type { StructuredConversationCommandController } from '../operations/structured-conversation-command-controller'

export const TRANSIENT_RECOVERY_CALLER = 'trusted-local:transient-error-continuation'
export const TRANSIENT_RECOVERY_MESSAGE =
  'Continue the previous task. Orca sent this automatically after a temporary provider error. Check the last action and its result before repeating any work.'

/** `generation()` lists only unfinished work, so it never holds the failed turn this decides on. */
const LATEST_TURN_WINDOW: JournalOperationWindowAnchors = {
  latestTurns: 1,
  withoutToolOutput: true,
  withoutReasoning: true
}

/** Runs on the execution host, so hidden chats and paired clients share exactly one retry budget. */
export function wireTransientRecovery(
  host: StructuredAgentSessionHost,
  sessions: ReadonlyMap<string, StructuredAgentSessionHostSession>
): StructuredAgentSessionTransientRecovery {
  return new StructuredAgentSessionTransientRecovery({
    now: host.deps.now,
    enabled: () => host.deps.transientRecovery?.enabled() === true,
    onDisabled: host.deps.transientRecovery?.onDisabled,
    onCompleted: (completed) => {
      if (!host.deps.transientRecovery) {
        return () => {}
      }
      return host.subscribeTurnCompletions({
        id: 'host-transient-error-recovery',
        emit: (event) => {
          if (event.type === 'completion' && !event.completion.awaitingUser) {
            const { sessionId, turnId, outcome } = event.completion
            completed(sessionId, turnId, outcome)
          }
        }
      })
    },
    snapshot: async (sessionId) => {
      const session = sessions.get(sessionId)
      const record = host.deps.store.getRecord(sessionId)
      if (
        !session ||
        !record ||
        record.provider !== 'codex' ||
        session.child?.close ||
        host.deps.hasOpenDispatch?.(record)
      ) {
        return null
      }
      const { items, submissions, cursor } = (
        await session.journal.reads.operationWindow(LATEST_TURN_WINDOW)
      ).snapshot
      const request = latestStructuredAgentSessionRequest(items, submissions)
      if (request?.kind !== 'turn' || request.turnState === 'running') {
        return null
      }
      return {
        turnId: request.id,
        fence: record.lease.runtimeFence,
        ...cursor,
        userItemId: latestStructuredAgentSessionUserItem(items)?.itemId ?? null,
        error: codexTransientTurnError(items, request.id)
      }
    },
    // Journal reads are async; the acceptance lock admits only this synchronous position check.
    unchanged: (sessionId, expected) => {
      const session = sessions.get(sessionId)
      const record = host.deps.store.getRecord(sessionId)
      if (!session || !record) {
        return false
      }
      const cursor = session.journal.cursor()
      return (
        record.lease.runtimeFence === expected.fence &&
        cursor.epoch === expected.epoch &&
        cursor.sequence === expected.sequence
      )
    },
    send: async (sessionId, operationId, beforeRun) => {
      const record = host.deps.store.getRecord(sessionId)
      const session = sessions.get(sessionId)
      if (!record || !session) {
        return false
      }
      const { items, submissions } = (
        await session.journal.reads.operationWindow(LATEST_TURN_WINDOW)
      ).snapshot
      const request = latestStructuredAgentSessionRequest(items, submissions)
      const turn = items.find((item) => readAgentJournalTurn(item.body)?.turnId === request?.id)
      const opener = turn && structuredAgentTurnAnchors(items, submissions).get(turn.itemId)
      const options = submissions.find(
        (submission) => agentJournalSubmissionKey(submission.clientMessageId) === opener
      )?.options
      const body: AgentJournalMessageItem = {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: TRANSIENT_RECOVERY_MESSAGE }]
      }
      const result = await host.send(
        { callerKey: TRANSIENT_RECOVERY_CALLER },
        {
          body,
          options,
          beforeRun,
          envelope: {
            sessionId,
            clientOperationId: operationId,
            expectedRuntimeFence: record.lease.runtimeFence,
            payloadFingerprint: computeAgentSessionPayloadFingerprint({
              method: 'agentSession.send',
              sessionId,
              fields: { body, options }
            })
          }
        }
      )
      return result.ok
    },
    logger: host.deps.logger
  })
}

/** Cancel pending continuation synchronously before admitting any newer user mutation. */
export function createTransientRecoveryMutationDelegates(
  recovery: () => StructuredAgentSessionTransientRecovery,
  context: Parameters<typeof structuredAgentSessionMutationDelegates>[0],
  attachContext: () => StructuredAgentSessionAttachContext,
  commands: StructuredConversationCommandController
) {
  const mutations = structuredAgentSessionMutationDelegates(context, attachContext)
  return {
    ...mutations,
    send: (...args: Parameters<StructuredConversationCommandController['send']>) => {
      if (args[0].callerKey !== TRANSIENT_RECOVERY_CALLER) {
        recovery().cancel(args[1].envelope.sessionId)
      }
      return commands.send(...args)
    },
    cancel: (...args: Parameters<typeof mutations.cancel>) =>
      recovery().beforeUserAction(args[1].envelope.sessionId, () => mutations.cancel(...args)),
    setOption: (...args: Parameters<typeof mutations.setOption>) =>
      recovery().beforeUserAction(args[1].envelope.sessionId, () => mutations.setOption(...args)),
    setTargetSelection: (...args: Parameters<typeof mutations.setTargetSelection>) =>
      recovery().beforeUserAction(args[1].envelope.sessionId, () =>
        mutations.setTargetSelection(...args)
      ),
    applyLaunchOptionsBatch: (...args: Parameters<typeof mutations.applyLaunchOptionsBatch>) => {
      args[0].forEach((sessionId) => recovery().cancel(sessionId))
      return mutations.applyLaunchOptionsBatch(...args)
    },
    changeThreadGoal: (...args: Parameters<typeof mutations.changeThreadGoal>) =>
      recovery().beforeUserAction(args[1].envelope.sessionId, () =>
        mutations.changeThreadGoal(...args)
      ),
    rewind: (...args: Parameters<typeof mutations.rewind>) =>
      recovery().beforeUserAction(args[1].envelope.sessionId, () => mutations.rewind(...args)),
    conversationCommand: (...args: Parameters<StructuredConversationCommandController['run']>) =>
      recovery().beforeUserAction(args[1].envelope.sessionId, () => commands.run(...args))
  }
}
