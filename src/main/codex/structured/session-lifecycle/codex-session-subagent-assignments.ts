import { getSystemCodexHomePath } from '../../configuration/homes/codex-home-paths'
import { CodexSubagentAssignmentRecovery } from '../background-work/codex-subagent-assignment-recovery'
import type { CodexOpenContext } from './codex-structured-session-start'

export function createCodexSessionSubagentAssignments(
  start: CodexOpenContext,
  threadId: string
): CodexSubagentAssignmentRecovery | undefined {
  const { input, launch, connection, translator, sessions } = start
  if (!translator) {
    return undefined
  }
  const sessionId = input.identity.sessionId
  const acquisitionGeneration = start.attempt.acquisitionGeneration
  return new CodexSubagentAssignmentRecovery({
    primaryThreadId: threadId,
    executions: start.subagentExecutions,
    connection,
    codexHome: launch.codexHome ?? launch.env?.CODEX_HOME ?? getSystemCodexHomePath(),
    wslDistro: input.launch?.location.wslDistro ?? null,
    isCurrent: () => {
      const active = sessions.get(sessionId)
      return (
        active?.connection === connection &&
        active.fence === input.fence &&
        active.acquisitionGeneration === acquisitionGeneration &&
        !active.ended
      )
    },
    publish: (assignment) =>
      translator.handle({
        type: 'notification',
        sessionId,
        threadId: assignment.parentThreadId,
        method: 'item/completed',
        params: {
          ...(assignment.parentTurnId ? { turnId: assignment.parentTurnId } : {}),
          item: {
            type: 'collabAgentToolCall',
            id: assignment.callId,
            tool: 'spawnAgent',
            status: 'completed',
            receiverThreadIds: [assignment.childThreadId],
            prompt: assignment.prompt
          }
        }
      }).accepted
  })
}
