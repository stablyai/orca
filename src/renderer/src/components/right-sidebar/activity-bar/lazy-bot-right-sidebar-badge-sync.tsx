import React, { Suspense } from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useBotForWorkspace, useBotGroupForWorkspace } from '../../bots/bot-workspace'

const LazyBotRightSidebarBadgeSync = lazyWithRetry(() => import('./BotRightSidebarBadgeSync'), {
  reloadKey: 'bot-right-sidebar-badge-sync'
})

export function BotRightSidebarBadgeSyncHost({
  workspaceKey
}: {
  workspaceKey: string | null
}): React.JSX.Element | null {
  const bot = useBotForWorkspace(workspaceKey)
  const group = useBotGroupForWorkspace(workspaceKey)
  if (bot === null && group === null) {
    return null
  }
  return (
    <Suspense fallback={null}>
      <LazyBotRightSidebarBadgeSync workspaceKey={workspaceKey} bot={bot} group={group} />
    </Suspense>
  )
}
