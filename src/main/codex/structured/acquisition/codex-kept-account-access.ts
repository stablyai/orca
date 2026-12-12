import { AgentSessionPreSpawnError } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import type { CodexStructuredLaunch } from '../session-lifecycle/codex-structured-session-state'

export async function assertKeptCodexAccountAccess(
  launch: Pick<
    CodexStructuredLaunch,
    'enforceAccountAccess' | 'accessAccountId' | 'retainedAccessAccountId'
  >,
  mayBeKept: () => Promise<boolean>
): Promise<void> {
  if (
    launch.enforceAccountAccess &&
    (!launch.accessAccountId || launch.retainedAccessAccountId !== launch.accessAccountId) &&
    (await mayBeKept())
  ) {
    throw new AgentSessionPreSpawnError(
      new Error(
        'The kept Codex account could not be verified. If its original account is allowed, restore that account and its launch settings, reopen this chat, then stop the earlier run.'
      ),
      { reason: 'projectAgentAccessDenied' }
    )
  }
}
