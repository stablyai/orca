import { readBots } from '@/lib/bot-catalog-snapshot'
import { workspaceMemberReason } from '@/lib/workspace/ownership/bot-member-limit'
import { useAppStore } from '@/store'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { isBotAgent } from '#shared/bot-types'
import { resolveWorkspaceAgent } from '#shared/bots/work/workspace-agent-resolution'

/** A Member opens an agent as a chat with the bot, never as the owner's own agent. True when it did, or
 *  when they may open none there. */
export function startsAsMemberChat(worktreeId: string, agent: TuiAgent): boolean {
  if (!workspaceMemberReason(useAppStore.getState(), worktreeId)) {
    return false
  }
  const bot = resolveWorkspaceAgent(readBots(), worktreeId)?.agent
  if (bot && isBotAgent(agent)) {
    void import('@/components/bots/chats/use-bot-new-chat-launch').then(({ startBotSideChat }) =>
      startBotSideChat(bot, agent, worktreeId)
    )
  }
  return true
}
