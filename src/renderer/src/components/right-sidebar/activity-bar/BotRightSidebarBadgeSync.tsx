import { useEffect } from 'react'
import type { useBotForWorkspace, useBotGroupForWorkspace } from '../../bots/bot-workspace'
import { useBotNeedsYouCount, useBotNow } from '../../bots/use-bot-now'
import { usePublishedBotsNeedsYou } from '../../bots/bot-needs-you-published'
import { useBotGroupMembers } from '../../bots/use-bot-group-members'
import { useBotRightSidebarBadgeStore } from './bot-right-sidebar-badge-store'

type ActiveBot = ReturnType<typeof useBotForWorkspace>
type ActiveBotGroup = ReturnType<typeof useBotGroupForWorkspace>

export type BotRightSidebarBadgeSyncProps = {
  workspaceKey: string | null
  bot: ActiveBot
  group: ActiveBotGroup
}

export function BotRightSidebarBadgeSync({
  workspaceKey,
  bot,
  group
}: BotRightSidebarBadgeSyncProps): null {
  const groupMembers = useBotGroupMembers(group)
  const now = useBotNow(bot)
  const botNeedsYou = useBotNeedsYouCount(bot, now)
  const groupNeedsYou = usePublishedBotsNeedsYou(groupMembers)
  const needsYou = group !== null ? groupNeedsYou : botNeedsYou
  const connectorsNeedingOwner = now.needs.filter((need) => need.kind === 'connector').length
  const setCounts = useBotRightSidebarBadgeStore((s) => s.setCounts)

  useEffect(() => {
    setCounts(workspaceKey, needsYou, connectorsNeedingOwner)
  }, [connectorsNeedingOwner, needsYou, setCounts, workspaceKey])

  useEffect(() => () => setCounts(null, 0, 0), [setCounts])

  return null
}

export default BotRightSidebarBadgeSync
