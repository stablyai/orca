import { botGroupRoomMembers, type BotGroup } from '../../shared/bots/bot-group'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { heldGroupMail, holdUnverifiedGroupMail } from './bot-group-runtime-registry'
import type { BotGroupRuntime } from './bot-group-runtime'
import { botGroupSessionMembershipCurrent } from './bot-group-session-access'
import { pausedBotChatHoldsMail } from './bot-paused-mail'

export function groupMailHeld(runtime: OrcaRuntimeService, sessionId: string): boolean {
  return botGroupSessionMembershipCurrent(runtime, sessionId)
    ? pausedBotChatHoldsMail(runtime, sessionId)
    : holdUnverifiedGroupMail(runtime, sessionId)
}

export function releaseVerifiedGroupMail(
  groups: BotGroupRuntime,
  group: Pick<BotGroup, 'members' | 'threads'>,
  onFailure: (error: unknown) => void
): void {
  const held = heldGroupMail.get(groups.db)
  if (!held?.size || !groups.runtime.bots.enabled()) {
    return
  }
  for (const { sessionId, botId } of botGroupRoomMembers(group).flat()) {
    if (!held.has(sessionId)) {
      continue
    }
    try {
      const bot = groups.runtime.bots.list().find((bot) => bot.id === botId)
      if (bot && !bot.paused && !pausedBotChatHoldsMail(groups.runtime, sessionId)) {
        groups.runtime.redriveVerifiedGroupMail(sessionId)
      }
      held.delete(sessionId)
    } catch (error) {
      onFailure(error)
    }
  }
}
