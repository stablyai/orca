import type { BotChatRow } from '#shared/bots/chats/bot-chat-row'
import {
  findBotGroupRoomOfSession,
  isBotGroupMemberSession,
  type BotGroup
} from '#shared/bots/groups/bot-group'
import { loadBotSubsystems } from '../../../../construction/bot-subsystems-slot'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { loadOrchestrationDbClass } from '../../../../orchestration/db/orchestration-db-class'

/** Match the listed chats to current seats in one roster pass. A bot that rejoins gets a new
 *  session. Its old chat still opens in that room but no longer represents membership. */
export function addBotChatGroupIds(
  runtime: OrcaRuntimeService,
  botId: string,
  chats: BotChatRow[]
): void {
  const rows = new Map(
    chats
      .filter((chat) => !chat.home && isBotGroupMemberSession(chat.id))
      .map((chat) => [chat.id, chat])
  )
  if (!rows.size) {
    return
  }
  try {
    const groups = runtime.parts.orchestration.getExistingOrchestrationDbForReceipts()?.botGroups
    if (groups?.botGroupStorageState() !== 'populated') {
      return
    }
    for (const group of groups.records.listBotGroups()) {
      const link = (members: BotGroup['members'], threadId?: string) => {
        const member = members.find((entry) => entry.botId === botId)
        const chat = member && rows.get(member.sessionId)
        if (chat) {
          chat.groupId = group.id
          if (threadId) {
            chat.threadId = threadId
          }
        }
      }
      link(group.members)
      for (const thread of group.threads ?? []) {
        link(thread.members, thread.id)
      }
    }
  } catch (error) {
    // Room metadata is optional. A failed read must not hide the bot's other chats.
    console.warn('[bots] Could not list group IDs for bot chats:', error)
  }
}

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
