import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Loader2, Pause, Plus, Search, Unplug, X } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { setVisibleWorktreeShortcutTargets } from '@/components/sidebar/worktree-list/listing/visible-worktrees'
import { useTranslate } from '@/i18n/use-translate'
import { updateBot, useBotHomeWorkspaces, useBots } from '@/lib/bot-catalog'
import { useBotHostDown } from '@/lib/bot-host-views'
import { cn } from '@/lib/class-names'
import { useCurrentWindowBotClaim } from '@/lib/workspace/ownership/window-ownership-client'
import { useSharedBotHostOf } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import type { Bot } from '../../../../shared/bot-types'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { BotWindowClaim } from '../../../../shared/window-ownership/window-claims'
import { botErrorMessage } from './bot-presentation'
import { botHostDownText } from './BotRowActivityLine'
import { BotSidebarList, useBotSidebarEntryWorkspaces } from './BotSidebarEntry'
import { BotWindowChatSearchResults } from './BotWindowChatSearchResults'
import { BotWindowHeader } from './BotWindowHeader'
import { useBotNewChatLaunch } from './use-bot-new-chat-launch'

function BotWindowPausedStrip({
  bot,
  readOnly
}: {
  bot: Bot
  readOnly: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const [resuming, setResuming] = useState(false)
  const handleResume = (): void => {
    setResuming(true)
    updateBot(bot, { paused: false })
      .catch((error: unknown) => toast.error(botErrorMessage(error)))
      .finally(() => setResuming(false))
  }
  return (
    <div
      role="status"
      data-bot-window-paused-strip=""
      className="mx-2 mb-1.5 flex shrink-0 items-center gap-2 rounded-md border border-status-warning-border bg-status-warning-background px-2.5 py-1.5 text-2xs"
    >
      <Pause className="size-3.5 shrink-0 text-status-warning" aria-hidden />
      <span className="min-w-0 flex-1 truncate font-medium text-foreground">
        {t('bots.row.paused', 'Paused')}
      </span>
      {readOnly ? null : (
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={resuming}
          onClick={handleResume}
        >
          {t('bots.paused.resume', 'Resume')}
        </Button>
      )}
    </div>
  )
}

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

function BotWindowChatsBody({
  bot,
  home,
  offline,
  readOnly,
  onOpenBot
}: {
  bot: Bot
  home: FolderWorkspace
  offline: boolean
  readOnly: boolean
  onOpenBot: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { ordered, workspaces, lineageChildrenByParentIdentity, activeLine } =
    useBotSidebarEntryWorkspaces(home)
  const workspaceId = folderWorkspaceKey(home.id)
  const { startSideChat } = useBotNewChatLaunch(bot, workspaceId)
  const [searchOpen, setSearchOpen] = useState(false)
  const [query, setQuery] = useState('')
  const searchButtonRef = useRef<HTMLButtonElement>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)

  const effectiveSearchOpen = searchOpen && !offline
  const showingSearchResults = effectiveSearchOpen && query.trim() !== ''

  // Keep Cmd+1..9 and workspace cycling scoped to this bot's home and its workers.
  useEffect(() => {
    setVisibleWorktreeShortcutTargets([
      { id: workspaceId, executionHostId: bot.hostId },
      ...ordered.map((worktree) => ({
        id: worktree.id,
        ...(worktree.hostId ? { executionHostId: worktree.hostId } : {})
      }))
    ])
    return () => setVisibleWorktreeShortcutTargets(null)
  }, [workspaceId, bot.hostId, ordered])

  useEffect(() => {
    if (effectiveSearchOpen) {
      searchInputRef.current?.focus()
    }
  }, [effectiveSearchOpen])

  const closeSearch = (): void => {
    setSearchOpen(false)
    setQuery('')
    requestAnimationFrame(() => searchButtonRef.current?.focus())
  }

  const searchLabel = t('bots.chats.search', 'Search chats and workers')
  const newChatLabel = t('sidebar.botWindow.newChat', 'New chat')

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-7 shrink-0 items-center gap-1 px-2.5 text-xs font-medium text-muted-foreground">
        <span className="truncate">{t('bots.chats.title', 'Chats')}</span>
        <span className="flex-1" />
        <Tooltip open={effectiveSearchOpen ? false : undefined}>
          <TooltipTrigger asChild>
            <Button
              ref={searchButtonRef}
              type="button"
              variant="muted-field-icon"
              size="icon-xs"
              disabled={offline}
              aria-label={searchLabel}
              aria-expanded={effectiveSearchOpen}
              data-bot-window-search-toggle=""
              onClick={() => {
                if (effectiveSearchOpen) {
                  closeSearch()
                } else {
                  setSearchOpen(true)
                }
              }}
            >
              <Search className="size-3.5" strokeWidth={2.25} />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={6}>
            {searchLabel}
          </TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost-muted"
              size="icon-xs"
              disabled={offline}
              aria-label={newChatLabel}
              data-bot-window-new-chat=""
              onClick={() => startSideChat(bot.agent)}
            >
              <Plus className="size-3.5" strokeWidth={2.25} />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={6}>
            {newChatLabel}
          </TooltipContent>
        </Tooltip>
      </div>

      {effectiveSearchOpen ? (
        <div
          className="shrink-0 px-2 pb-1.5"
          onKeyDown={(event) => {
            if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
              event.preventDefault()
              event.stopPropagation()
              closeSearch()
            }
          }}
        >
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              ref={searchInputRef}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={searchLabel}
              aria-label={searchLabel}
              density="compact"
              inset="leadingIcon"
              adornment={query ? 'trailing' : 'none'}
            />
            {query ? (
              <button
                type="button"
                aria-label={t('bots.search.clear', 'Clear search')}
                className="absolute top-1/2 right-1.5 flex size-5 -translate-y-1/2 items-center justify-center rounded-sm text-muted-foreground hover:text-foreground"
                onClick={() => {
                  setQuery('')
                  searchInputRef.current?.focus()
                }}
              >
                <X className="size-3" />
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {showingSearchResults ? (
        <BotWindowChatSearchResults bot={bot} query={query} workspaceId={workspaceId} />
      ) : null}

      <fieldset disabled={offline} className="contents">
        <div
          data-bot-window-chat-list=""
          data-bot-window-readonly={readOnly ? 'true' : undefined}
          className={cn(
            'bot-sidebar-scrollbar flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-y-contain px-1.5 pb-2 [overflow-anchor:none]',
            showingSearchResults && 'hidden'
          )}
        >
          <div
            className={cn(
              'flex flex-col gap-1',
              (bot.paused || offline) && 'opacity-60',
              offline && 'pointer-events-none'
            )}
          >
            <BotSidebarList
              bot={bot}
              workspaces={workspaces}
              allWorkspaces={ordered}
              lineageChildrenByParentIdentity={lineageChildrenByParentIdentity}
              activeLine={activeLine}
              allowFold={false}
              onOpen={onOpenBot}
            />
          </div>
        </div>
      </fieldset>
    </div>
  )
}

/** Presentational bot-window sidebar body, shared by the live window and component fixtures. */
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
  const offline = down !== null
  const readOnly = useSharedBotHostOf(hostId) !== null

  return (
    <div data-bot-window-sidebar="" className="flex min-h-0 flex-1 flex-col">
      <BotWindowHeader bot={bot} home={home} claim={claim} onOpenHome={onOpenBot} />
      {bot && down ? <BotWindowOfflineStrip down={down} /> : null}
      {bot && !down && bot.paused ? <BotWindowPausedStrip bot={bot} readOnly={readOnly} /> : null}
      {bot && home ? (
        <BotWindowChatsBody
          bot={bot}
          home={home}
          offline={offline}
          readOnly={readOnly}
          onOpenBot={onOpenBot}
        />
      ) : null}
    </div>
  )
}

/** Scoped sidebar for a popped-out bot window: header + always-unfolded chats and workers, no app rows. */
export function BotWindowSidebar({ onOpenBot }: { onOpenBot: () => void }): React.JSX.Element {
  const claim = useCurrentWindowBotClaim()
  const bots = useBots()
  const homes = useBotHomeWorkspaces(bots, [])

  const bot = useMemo(
    () =>
      claim
        ? (bots.find((entry) => entry.id === claim.botId && entry.hostId === claim.hostId) ??
          bots.find(
            (entry) =>
              entry.hostId === claim.hostId &&
              folderWorkspaceKey(entry.folderWorkspaceId) === claim.homeWorkspaceKey
          ) ??
          null)
        : null,
    [bots, claim]
  )

  const home = useMemo(
    () =>
      bot
        ? (homes.find(
            (folder) =>
              folder.id === bot.folderWorkspaceId && getRepoExecutionHostId(folder) === bot.hostId
          ) ??
          homes.find((folder) => folder.id === bot.folderWorkspaceId) ??
          null)
        : null,
    [bot, homes]
  )

  return <BotWindowSidebarView bot={bot} home={home} claim={claim} onOpenBot={onOpenBot} />
}
