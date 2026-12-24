import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { WslMoveChatFacts } from '../../persistence/moving-wsl-projects/quiescence/wsl-move-terminal-gate'
import { WSL_MOVE_UNREAD_CHATS_ID } from '../../../shared/wsl-move/wsl-move-driver-types'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'

/** Loads the chat host as the pause does, so a chat it would find is never missed here. */
export async function readWslMoveBlockingChats(
  runtime: Pick<OrcaRuntimeService, 'ensureStructuredAgentSessionHost'>,
  workspaceIds: readonly string[]
): Promise<readonly WslMoveChatFacts[]> {
  if (workspaceIds.length === 0) {
    return []
  }
  try {
    await runtime.ensureStructuredAgentSessionHost()
    const host = getStructuredAgentSessionHost()
    if (!host) {
      throw new Error('structured_agent_session_host_unavailable')
    }
    return await host.sleepWorkspace.moveBlockingChats(workspaceIds)
  } catch (error) {
    // The pause needs this host too, so it would refuse as well.
    console.warn('[wsl-move] Could not read native chats:', error)
    return [
      {
        sessionId: WSL_MOVE_UNREAD_CHATS_ID,
        workspaceId: workspaceIds[0],
        title: null,
        state: 'unverifiable'
      }
    ]
  }
}
