import {
  findBotGroupRoomOfSession,
  isBotGroupMemberSession
} from '../../../../shared/bots/groups/bot-group'
import { loadBotSubsystems } from '../../construction/bot-subsystems-slot'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { loadOrchestrationDbClass } from '../../orchestration/db/orchestration-db-class'

/** A group member's chat is read in its room, which a focused window opens. With no window, or the
 *  room gone, the chat gets its tab like any other. */
export async function focusOpensBotGroupRoom(
  runtime: OrcaRuntimeService,
  sessionId: string
): Promise<boolean> {
  if (!isBotGroupMemberSession(sessionId) || !runtime.isAuthoritativeWindowLive(null)) {
    return false
  }
  // Room storage may create the orchestration DB synchronously.
  const [bots] = await Promise.all([loadBotSubsystems(), loadOrchestrationDbClass()])
  return findBotGroupRoomOfSession(bots.runtimeBotGroups(runtime).store.list(), sessionId) !== null
}
