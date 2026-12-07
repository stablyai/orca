import React, { useCallback, useEffect, useMemo, useRef } from 'react'
import {
  setVisibleWorktreeShortcutTargets,
  type VisibleWorktreeShortcutTarget
} from '@/components/sidebar/worktree-list/listing/visible-worktrees'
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
import { BotSidebarEntry, useBotSidebarEntryWorkspaces } from './BotSidebarEntry'
import { SidebarBotsSection } from './SidebarBotsSection'
import {
  BotWindowOfflineStrip,
  BotWindowUnresolvedBotRow,
  useUnresolvedBotHostStatus
} from './BotWindowOfflineRows'
import { buildBotWindowShortcutTargets } from './bot-window-shortcut-targets'
import type { CurrentWindowBotEntry } from './use-current-window-bot'

const claimEntryKey = (claim: BotWindowClaim): string => `${claim.hostId}|${claim.botId}`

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

/** Scoped sidebar for a popped-out bot window: uses the real Bots section bar and list, scoped to this window. */
export default function BotWindowSidebar({
  onOpenBot
}: {
  onOpenBot: () => void
}): React.JSX.Element {
  return <SidebarBotsSection onOpenBot={onOpenBot} windowScoped />
}
