import { findBotGroupRoomOfSession, isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import { loadBotSubsystems } from '../../../../construction/bot-subsystems-slot'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { loadOrchestrationDbClass } from '../../../../orchestration/db/orchestration-db-class'

/** A group member's chat is read in its room, which a focused window opens. With no window, or the
 *  room gone, the chat gets its tab like any other. */
export async function focusOpensBotGroupRoom(
  runtime: OrcaRuntimeService,
  sessionId: string
): Promise<boolean> {
  // A reloading window drops the focus event.
  const windowReady = () =>
    runtime.parts.window.getGraphStatus() === 'ready' &&
    runtime.parts.window.isAuthoritativeWindowLive(null)
  if (!isBotGroupMemberSession(sessionId) || !windowReady()) {
    return false
  }
  try {
    // Room storage may create the orchestration DB synchronously.
    const [bots] = await Promise.all([loadBotSubsystems(), loadOrchestrationDbClass()])
    const groups = bots.runtimeBotGroups(runtime).store.list()
    // The window may have closed while these loaded.
    return findBotGroupRoomOfSession(groups, sessionId) !== null && windowReady()
  } catch (error) {
    // An unreadable room store must not keep the chat from opening.
    console.warn('[bots] Could not read group rooms for a member chat:', error)
    return false
  }
}
