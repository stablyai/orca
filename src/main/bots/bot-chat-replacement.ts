import { isOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { handOverCoordinatorChatRuns } from '../runtime/orchestration/db/runs/run-coordinator-handover'

export function handOverBotChatRuns(
  runtime: Pick<OrcaRuntimeService, 'getOrchestrationDb'>,
  from: string | null,
  to: string
): void {
  if (from && isOrcaSessionId(from) && isOrcaSessionId(to)) {
    handOverCoordinatorChatRuns(runtime.getOrchestrationDb(), from, to)
  }
}

/** `/new` and an agent change alike: nothing reads the replaced Chat's unread mail again. */
export async function dropReplacedChatMail(
  runtime: OrcaRuntimeService,
  botId: string,
  replaced: string | null
): Promise<void> {
  if (replaced) {
    // Loaded here: the request outcomes reach bot groups, which open Chats through this module.
    const { dropUnreadBotRequests } =
      await import('../runtime/rpc/methods/orchestration/messaging/bot-request-outcome')
    await dropUnreadBotRequests(runtime, botId, 'new-chat', replaced)
  }
}
