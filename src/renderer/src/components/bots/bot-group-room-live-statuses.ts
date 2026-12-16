import { createAgentStatusEpochSelector } from '@/lib/agent-status/evidence/agent-status-epoch-selector'
import type { AppState } from '@/store/types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import {
  botGroupRoomMembersOf,
  botGroupStatus,
  type BotGroupDot
} from '../../../../shared/bots/bot-group-status'

/** Each room's live dot, the original room's and every thread's, recomputed once per status epoch. */
export const createRoomLiveStatusesSelector = () =>
  createAgentStatusEpochSelector(
    (
      state: Pick<AppState, 'agentStatusEpoch' | 'agentStatusByPaneKey'>,
      group: Pick<BotGroup, 'id' | 'members' | 'threads'>
    ) => {
      const now = Date.now()
      const byRoomId = new Map<string, BotGroupDot>()
      const roomIds = [group.id, ...(group.threads ?? []).map((thread) => thread.id)]
      for (const roomId of roomIds) {
        const members = botGroupRoomMembersOf(group, roomId)
        byRoomId.set(roomId, botGroupStatus({ members }, state.agentStatusByPaneKey, now))
      }
      return byRoomId
    }
  )
