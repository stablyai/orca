import type { AiVaultSession } from '../../../../../shared/ai-vault/contracts/ai-vault-types'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { readBotGroupsForOpen } from '../../bot-group-list'
import { readBotGroupsOnHost } from '../../bot-group-catalog-snapshot'
import { openBotGroupRoom } from '../../bot-group-catalog'
import { botGroupRoomOfRow } from '../../bot-group-room-history'
import type { StructuredSessionOpenFeedback } from './activate-ai-vault-structured-session'

/** Wait for the owning host to list the room before deciding how to open the member's session. */
export async function openBotGroupMemberRoom(
  session: Pick<AiVaultSession, 'structuredSession'> & { agent?: string },
  host: ExecutionHostId,
  options: {
    current: () => boolean
    retry: () => Promise<unknown>
    feedback: StructuredSessionOpenFeedback
    requireRoom?: boolean
  }
): Promise<'handled' | 'missing' | 'superseded'> {
  const { current, feedback, requireRoom, retry } = options
  const cached = readBotGroupsOnHost(host)
  let groups = cached
  let room = cached && botGroupRoomOfRow(cached, session)
  if (!room) {
    groups = await readBotGroupsForOpen(host)
    if (groups && groups !== cached) {
      room = botGroupRoomOfRow(groups, session)
    }
  }
  if (!current()) {
    return 'superseded'
  }
  if (room) {
    return (await openBotGroupRoom(room.group, room.roomId, room.label, current))
      ? 'handled'
      : 'superseded'
  }
  if (!groups || requireRoom) {
    feedback.unavailable(session.agent, {
      detail: groups ? 'Group room not found.' : 'Group list not loaded.',
      retry: () => void retry().catch(() => {})
    })
    return 'handled'
  }
  return 'missing'
}
