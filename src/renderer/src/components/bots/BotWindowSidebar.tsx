import React, { useEffect } from 'react'
import { Loader2, Unplug } from 'lucide-react'
import { setVisibleWorktreeShortcutTargets } from '@/components/sidebar/worktree-list/listing/visible-worktrees'
import { useTranslate } from '@/i18n/use-translate'
import { useBotHostDown } from '@/lib/bot-host-views'
import { useAppStore } from '@/store'
import type { Bot } from '../../../../shared/bot-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import {
  folderWorkspaceKey,
  getActiveSidebarWorkspaceId
} from '../../../../shared/workspace/identity/workspace-scope'
import type { BotWindowClaim } from '../../../../shared/window-ownership/window-claims'
import { botHostDownText } from './BotRowActivityLine'
import { BotSidebarEntry, useBotSidebarEntryWorkspaces } from './BotSidebarEntry'
import { buildBotWindowShortcutTargets } from './bot-window-shortcut-targets'
import { useCurrentWindowBot } from './use-current-window-bot'

function BotWindowOfflineStrip({ down }: { down: 'offline' | 'connecting' }): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      role="status"
      data-bot-window-offline-strip=""
      className="mx-2 mb-1.5 flex shrink-0 items-center gap-2 rounded-md border border-worktree-sidebar-border/80 bg-worktree-sidebar-foreground/4 px-2.5 py-1.5 text-2xs text-muted-foreground"
    >
      {down === 'connecting' ? (
        <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden />
      ) : (
        <Unplug className="size-3.5 shrink-0" aria-hidden />
      )}
      <span className="min-w-0 flex-1 leading-4">
        {down === 'connecting'
          ? botHostDownText(t, down)
          : t(
              'sidebar.botWindow.offlineNotice',
              'Host is offline. Actions are unavailable until it reconnects.'
            )}
      </span>
    </div>
  )
}

function BotWindowScopedBody({
  bot,
  home,
  isHomeActive,
  onOpenBot
}: {
  bot: Bot
  home: FolderWorkspace
  isHomeActive: boolean
  onOpenBot: () => void
}): React.JSX.Element {
  const workspaceId = folderWorkspaceKey(home.id)
  const { workspaces } = useBotSidebarEntryWorkspaces(home)

  // Keep Cmd+1..9 and workspace cycling scoped to this bot's home and shown workers.
  useEffect(() => {
    setVisibleWorktreeShortcutTargets(
      buildBotWindowShortcutTargets(workspaceId, bot.hostId, workspaces)
    )
    return () => setVisibleWorktreeShortcutTargets(null)
  }, [workspaceId, bot.hostId, workspaces])

  return (
    <div
      data-bot-window-chat-list=""
      className="bot-sidebar-scrollbar flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-y-contain px-1.5 pb-2 [overflow-anchor:none]"
    >
      <BotSidebarEntry
        bot={bot}
        home={home}
        isActive={isHomeActive}
        onOpen={onOpenBot}
        alwaysExpanded
      />
    </div>
  )
}

/** Presentational bot-window sidebar body: bot entry + chats/workers in main sidebar style, no header block. */
export function BotWindowSidebarView({
  bot,
  home,
  claim,
  onOpenBot
}: {
  bot: Bot | null
  home: FolderWorkspace | null
  claim: BotWindowClaim | null
  onOpenBot: () => void
}): React.JSX.Element {
  const hostId = bot?.hostId ?? claim?.hostId ?? LOCAL_EXECUTION_HOST_ID
  const down = useBotHostDown(hostId)
  const activeWorkspaceId = useAppStore((s) =>
    getActiveSidebarWorkspaceId(s.activeWorkspaceKey, s.activeWorktreeId)
  )
  const homeKey = home ? folderWorkspaceKey(home.id) : null
  const isHomeActive = homeKey !== null && activeWorkspaceId === homeKey

  return (
    <div
      data-bot-window-sidebar=""
      data-bot-window-bot-id={bot?.id ?? claim?.botId}
      data-bot-window-host-id={hostId}
      className="flex min-h-0 flex-1 flex-col pt-1"
    >
      {bot && down ? <BotWindowOfflineStrip down={down} /> : null}
      {bot && home ? (
        <BotWindowScopedBody
          bot={bot}
          home={home}
          isHomeActive={isHomeActive}
          onOpenBot={onOpenBot}
        />
      ) : null}
    </div>
  )
}

/** Scoped sidebar for a popped-out bot window: same row style as main sidebar, no header block or app rows. */
export default function BotWindowSidebar({
  onOpenBot
}: {
  onOpenBot: () => void
}): React.JSX.Element {
  const { claim, bot, home } = useCurrentWindowBot()
  return <BotWindowSidebarView bot={bot} home={home} claim={claim} onOpenBot={onOpenBot} />
}
