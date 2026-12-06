import React, { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { Loader2, Unplug } from 'lucide-react'
import {
  setVisibleWorktreeShortcutTargets,
  type VisibleWorktreeShortcutTarget
} from '@/components/sidebar/worktree-list/listing/visible-worktrees'
import { useTranslate } from '@/i18n/use-translate'
import {
  readBotHostListed,
  readBotHostListFailed,
  subscribeToBotChanges
} from '@/lib/bot-catalog-snapshot'
import { readBotHostDown, useBotHostDown } from '@/lib/bot-host-views'
import { cn } from '@/lib/class-names'
import { useAppStore } from '@/store'
import type { Bot } from '../../../../shared/bot-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import {
  folderWorkspaceKey,
  getActiveSidebarWorkspaceId
} from '../../../../shared/workspace/identity/workspace-scope'
import type { BotWindowClaim } from '../../../../shared/window-ownership/window-claims'
import { botHostDownText } from './BotRowActivityLine'
import { BotSidebarEntry, useBotSidebarEntryWorkspaces } from './BotSidebarEntry'
import { BOT_SIDEBAR_ROW_CLASS_NAME } from './BotSidebarRow'
import { buildBotWindowShortcutTargets } from './bot-window-shortcut-targets'
import { useCurrentWindowBots, type CurrentWindowBotEntry } from './use-current-window-bot'

const claimEntryKey = (claim: BotWindowClaim): string => `${claim.hostId}|${claim.botId}`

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

type UnresolvedBotHostStatus = 'loading' | 'offline' | 'connecting' | 'missing'

function readUnresolvedBotHostStatus(hostId: ExecutionHostId): UnresolvedBotHostStatus {
  const down = readBotHostDown(hostId)
  if (down !== null) {
    return down
  }
  if (readBotHostListed(hostId) || readBotHostListFailed(hostId)) {
    return 'missing'
  }
  return 'loading'
}

function useUnresolvedBotHostStatus(hostId: ExecutionHostId): UnresolvedBotHostStatus {
  const read = useCallback(() => readUnresolvedBotHostStatus(hostId), [hostId])
  return useSyncExternalStore(subscribeToBotChanges, read, read)
}

function BotWindowUnresolvedBotRow({
  claim,
  bot
}: {
  claim: BotWindowClaim
  bot: Bot | null
}): React.JSX.Element | null {
  const t = useTranslate()
  const status = useUnresolvedBotHostStatus(claim.hostId)
  // While the host's bot list is still loading, show nothing rather than a false offline row.
  if (status === 'loading') {
    return null
  }
  const statusText =
    status === 'offline' || status === 'connecting'
      ? botHostDownText(t, status)
      : t('bots.offline', 'Offline')
  return (
    <div
      role="status"
      data-bot-window-unresolved-bot={claim.botId}
      data-bot-window-offline="true"
      className={cn(BOT_SIDEBAR_ROW_CLASS_NAME, 'cursor-default opacity-60')}
    >
      <span className="mr-2 flex size-8 shrink-0 items-center justify-center rounded-md bg-worktree-sidebar-foreground/6 text-muted-foreground">
        {status === 'connecting' ? (
          <Loader2 className="size-4 animate-spin" aria-hidden />
        ) : (
          <Unplug className="size-4" aria-hidden />
        )}
      </span>
      <div className="flex min-w-0 flex-1 flex-col justify-center">
        <span className="truncate text-[13px] leading-5 font-medium text-muted-foreground">
          {bot?.name ?? t('sidebar.botWindow.offlineBot', 'Offline bot')}
        </span>
        <span className="truncate text-2xs leading-4 text-muted-foreground">{statusText}</span>
      </div>
    </div>
  )
}

function BotWindowSingleUnresolvedBody({
  claim,
  bot
}: {
  claim: BotWindowClaim
  bot: Bot | null
}): React.JSX.Element | null {
  const status = useUnresolvedBotHostStatus(claim.hostId)
  if (status === 'loading') {
    return null
  }
  return (
    <div
      data-bot-window-chat-list=""
      className="bot-sidebar-scrollbar flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-y-contain px-1.5 pb-2 [overflow-anchor:none]"
    >
      <BotWindowUnresolvedBotRow claim={claim} bot={bot} />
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

function BotWindowMultiBotEntry({
  entryKey,
  bot,
  home,
  isActive,
  onOpenBot,
  onReportTargets
}: {
  entryKey: string
  bot: Bot
  home: FolderWorkspace
  isActive: boolean
  onOpenBot: () => void
  onReportTargets: (entryKey: string, targets: VisibleWorktreeShortcutTarget[] | null) => void
}): React.JSX.Element {
  const homeKey = folderWorkspaceKey(home.id)
  const { workspaces } = useBotSidebarEntryWorkspaces(home)

  useEffect(() => {
    onReportTargets(entryKey, buildBotWindowShortcutTargets(homeKey, bot.hostId, workspaces))
    return () => onReportTargets(entryKey, null)
  }, [entryKey, homeKey, bot.hostId, workspaces, onReportTargets])

  return <BotSidebarEntry bot={bot} home={home} isActive={isActive} onOpen={onOpenBot} />
}

function BotWindowMultiScopedBody({
  entries,
  activeWorkspaceId,
  onOpenBot
}: {
  entries: readonly CurrentWindowBotEntry[]
  activeWorkspaceId: string | null
  onOpenBot: () => void
}): React.JSX.Element {
  const orderedKeys = useMemo(() => entries.map((entry) => claimEntryKey(entry.claim)), [entries])
  const orderedKeysRef = useRef(orderedKeys)
  const targetsByKeyRef = useRef(new Map<string, VisibleWorktreeShortcutTarget[]>())

  const publishTargets = useCallback(() => {
    const merged: VisibleWorktreeShortcutTarget[] = []
    for (const key of orderedKeysRef.current) {
      const targets = targetsByKeyRef.current.get(key)
      if (targets) {
        merged.push(...targets)
      }
    }
    setVisibleWorktreeShortcutTargets(merged)
  }, [])

  const handleReportTargets = useCallback(
    (entryKey: string, targets: VisibleWorktreeShortcutTarget[] | null) => {
      if (targets === null) {
        targetsByKeyRef.current.delete(entryKey)
      } else {
        targetsByKeyRef.current.set(entryKey, targets)
      }
      publishTargets()
    },
    [publishTargets]
  )

  useEffect(() => {
    orderedKeysRef.current = orderedKeys
    publishTargets()
  }, [orderedKeys, publishTargets])

  useEffect(() => () => setVisibleWorktreeShortcutTargets(null), [])

  return (
    <div
      data-bot-window-chat-list=""
      className="bot-sidebar-scrollbar flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto overscroll-y-contain px-1.5 pb-2 [overflow-anchor:none]"
    >
      {entries.map((entry) => {
        const key = claimEntryKey(entry.claim)
        if (!entry.bot || !entry.home) {
          return <BotWindowUnresolvedBotRow key={key} claim={entry.claim} bot={entry.bot} />
        }
        return (
          <BotWindowMultiBotEntry
            key={key}
            entryKey={key}
            bot={entry.bot}
            home={entry.home}
            isActive={activeWorkspaceId === folderWorkspaceKey(entry.home.id)}
            onOpenBot={onOpenBot}
            onReportTargets={handleReportTargets}
          />
        )
      })}
    </div>
  )
}

/** Presentational bot-window sidebar body: one or more bot entries in main sidebar style, no header block. */
export function BotWindowSidebarView({
  bot,
  home,
  claim,
  entries,
  onOpenBot
}: {
  bot: Bot | null
  home: FolderWorkspace | null
  claim: BotWindowClaim | null
  entries?: readonly CurrentWindowBotEntry[]
  onOpenBot: () => void
}): React.JSX.Element {
  const hostId = bot?.hostId ?? claim?.hostId ?? LOCAL_EXECUTION_HOST_ID
  const down = useBotHostDown(hostId)
  const activeWorkspaceId = useAppStore((s) =>
    getActiveSidebarWorkspaceId(s.activeWorkspaceKey, s.activeWorktreeId)
  )
  const allEntries = useMemo<readonly CurrentWindowBotEntry[]>(() => {
    if (entries !== undefined) {
      return entries
    }
    if (claim) {
      return [{ claim, bot, home }]
    }
    return []
  }, [entries, claim, bot, home])
  const isMulti = allEntries.length > 1
  const singleEntry = allEntries[0]
  const resolvedBot = singleEntry?.bot ?? bot
  const resolvedHome = singleEntry?.home ?? home
  const resolvedClaim = singleEntry?.claim ?? claim
  const homeKey = resolvedHome ? folderWorkspaceKey(resolvedHome.id) : null
  const isHomeActive = homeKey !== null && activeWorkspaceId === homeKey

  return (
    <div
      data-bot-window-sidebar=""
      data-bot-window-bot-id={resolvedBot?.id ?? resolvedClaim?.botId}
      data-bot-window-host-id={hostId}
      className="flex min-h-0 flex-1 flex-col pt-1"
    >
      {!isMulti && (resolvedBot || resolvedClaim) && down ? (
        <BotWindowOfflineStrip down={down} />
      ) : null}
      {isMulti ? (
        <BotWindowMultiScopedBody
          entries={allEntries}
          activeWorkspaceId={activeWorkspaceId}
          onOpenBot={onOpenBot}
        />
      ) : resolvedBot && resolvedHome ? (
        <BotWindowScopedBody
          bot={resolvedBot}
          home={resolvedHome}
          isHomeActive={isHomeActive}
          onOpenBot={onOpenBot}
        />
      ) : resolvedClaim ? (
        <BotWindowSingleUnresolvedBody claim={resolvedClaim} bot={resolvedBot} />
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
  const entries = useCurrentWindowBots()
  const primary = entries[0]
  return (
    <BotWindowSidebarView
      bot={primary?.bot ?? null}
      home={primary?.home ?? null}
      claim={primary?.claim ?? null}
      entries={entries}
      onOpenBot={onOpenBot}
    />
  )
}
