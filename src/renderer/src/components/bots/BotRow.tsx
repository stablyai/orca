import React, { useEffect, useId, useState } from 'react'
import { ChevronDown, Loader2, Plus, Server } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import StatusIndicator from '@/components/sidebar/workspace-card/surface/StatusIndicator'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { openBotWorkspace, startBotSession, updateBot } from '@/lib/bot-catalog'
import {
  focusWindowByKey,
  routeWorkspaceSelectionToOwner
} from '@/lib/workspace/ownership/window-ownership-client'
import { WindowMarkerBadge } from '@/components/window-ownership/WindowMarkerBadge'
import {
  endSharedBotPendingOpen,
  rememberSharedBotOpen,
  useSharedBotPendingOpen
} from '@/lib/shared-bot-pending-open'
import { endTeammateView } from '@/runtime/teammate-view/teammate-view-owner'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import {
  homeOfPersonWorkspace,
  isPersonWorkspaceKey
} from '../../../../shared/workspace/identity/person-workspace-key'
import { useAppStore } from '@/store'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useBotUpNextUnseen } from '@/lib/bot-up-next-unseen'
import { cn } from '@/lib/class-names'
import { getWorktreeStatusLabel } from '@/lib/workspace/activity/worktree-status'
import type { Bot } from '../../../../shared/bot-types'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import { botErrorMessage } from './bot-presentation'
import {
  botFoldLiveStatus,
  type BotWorkspaceLiveCounts
} from '../../../../shared/bots/bot-sidebar-workspaces'
import { BotAvatar } from './BotAvatar'
import { FOLD_TOGGLE_CLASS } from './BotChatRowControls'
import { botRowLineAge, BotRowLineView } from './BotRowActivityLine'
import { BotRowMenuFooter, BotRowMenuItems, BotRowWindowMenuItems } from './BotRowContextMenu'
import { BotSidebarRow, type BotSidebarRowSelection } from './BotSidebarRow'
import { revealBotHome } from './BotHoverNeedsYou'
import { BotHoverDetails, useBotRowDetails } from './BotHoverDetails'
import { usageLimitStopBadgeTip } from './BotUsageLimitMark'
import { BotUpNextCount } from './BotUpNextCount'
import { revealBotUpNext } from './bot-up-next-reveal'
import { setBotPurpose } from './bot-purpose-cache'
import { botSidebarEntryKey } from './bot-sidebar-entry-keys'
import { BotShareMark, useBotShareLine } from './sharing/BotShareMark'
import { useSharedBotHostOf } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { BotTeamShareDialogHost } from './team-share/BotTeamShareDialogHost'
import { useBotPanelSharing } from './team-share/use-bot-panel-sharing'
import { startAndOpenBotChat } from './bot-session-open'

type BotRowFold = {
  folded: boolean
  total: number
  counts: BotWorkspaceLiveCounts
  onToggle: () => void
}

type BotRowProps = {
  bot: Bot
  home: FolderWorkspace
  isActive: boolean
  onOpen: () => void
  /** The fold toggle for a bot with workspaces. */
  fold?: BotRowFold | null
  /** Set when another window owns this bot's home; renders as a quiet marker row with zero host reads. */
  windowMarkerKey?: string | null
  /** The Bots section's reorder: this row is where a drag starts. */
  dragHandle?: boolean
  beginRename?: boolean
  onBeginRenameConsumed?: () => void
  selection?: BotSidebarRowSelection
}

export function BotRow({
  bot,
  home,
  isActive,
  onOpen,
  fold = null,
  windowMarkerKey = null,
  dragHandle = false,
  beginRename = false,
  onBeginRenameConsumed,
  selection
}: BotRowProps): React.JSX.Element {
  const isMarker = Boolean(windowMarkerKey)
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const details = useBotRowDetails(bot, home, { skipHostReads: isMarker })
  const { workspaceId, status, hostLabel, down, offline, description, line, limit, now } = details
  const isUnread = home.isUnread && !offline
  const upNextNew = useBotUpNextUnseen(isMarker ? null : bot)
  const age = isMarker || offline ? null : botRowLineAge(line, now, intlLocale)
  const shareLine = useBotShareLine(bot)
  const pendingOpen = useSharedBotPendingOpen()
  const opening = !isMarker && pendingOpen?.hostId === bot.hostId && pendingOpen.botId === bot.id
  // A teammate's agent: its owner's computer runs it, named by the share mark, and only the owner manages it.
  const shared = useSharedBotHostOf(bot.hostId) !== null
  const [startingChat, setStartingChat] = useState(false)
  const [showStartingChat, setShowStartingChat] = useState(false)
  const hostPill = hostLabel && !shared ? <BotRowHostIcon label={hostLabel} /> : null
  // The Bots search matches purposes from what each listed row shows; it never reads SOUL.md.
  const purposeKey = botSidebarEntryKey(bot)
  useEffect(() => {
    if (!isMarker) {
      setBotPurpose(purposeKey, description)
    }
  }, [isMarker, purposeKey, description])
  useEffect(() => () => setBotPurpose(purposeKey, null), [purposeKey])

  // Opening never unfolds; only the chevron folds. A double-click's second click renames, a held key repeats.
  const open = (event: { detail: number; repeat?: boolean }): void => {
    if (event.detail > 1 || event.repeat) {
      return
    }
    if (windowMarkerKey) {
      void focusWindowByKey(windowMarkerKey).catch((error: unknown) => {
        console.warn('[ownership] Focus bot window failed:', error)
      })
      return
    }
    openBotFromSidebar(bot, onOpen)
  }
  const { sharing, setSharing, sharingOffered } = useBotPanelSharing()
  return (
    <>
      <BotSidebarRow
        avatar={<BotAvatar bot={bot} className="size-8 rounded-md text-sm" />}
        name={bot.name}
        nameMark={shareLine ? <BotShareMark line={shareLine} /> : null}
        windowBadge={
          isMarker && windowMarkerKey ? (
            <WindowMarkerBadge windowKey={windowMarkerKey} variant="icon" />
          ) : null
        }
        windowMarkerKey={windowMarkerKey}
        workspaceId={workspaceId}
        hostId={bot.hostId}
        status={offline ? null : status}
        // The badge alone says it: its tip names the limit and when it resumes.
        stopTip={
          !isMarker && !offline && limit
            ? usageLimitStopBadgeTip(t, limit.stop, now, intlLocale)
            : null
        }
        isUnread={isUnread}
        isActive={isMarker ? false : isActive || opening}
        expanded={fold ? !fold.folded : undefined}
        dimmed={bot.paused || offline}
        actionsDisabled={offline || shared}
        dragHandle={dragHandle}
        beginRename={beginRename}
        onBeginRenameConsumed={onBeginRenameConsumed}
        onOpen={open}
        onRename={async (name) => {
          try {
            await updateBot(bot, { name })
          } catch (error) {
            throw new Error(botErrorMessage(error))
          }
        }}
        age={age}
        nameAction={
          offline || shared ? null : (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost-inset"
                  size="icon-xs"
                  aria-label={t(
                    'components.native-chat.slashCommandDescriptions.newChat',
                    'Start a new chat'
                  )}
                  disabled={startingChat}
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={(event) => {
                    event.stopPropagation()
                    if (startingChat) {
                      return
                    }
                    setStartingChat(true)
                    const timer = window.setTimeout(() => setShowStartingChat(true), 200)
                    void startAndOpenBotChat(
                      bot,
                      () => startBotSession(bot, { agent: bot.agent }),
                      (error) => toast.error(botErrorMessage(error))
                    ).finally(() => {
                      window.clearTimeout(timer)
                      setStartingChat(false)
                      setShowStartingChat(false)
                    })
                  }}
                >
                  {showStartingChat ? <Loader2 className="animate-spin" /> : <Plus />}
                </Button>
              </TooltipTrigger>
              <TooltipContent side="top" sideOffset={4}>
                {t('components.native-chat.slashCommandDescriptions.newChat', 'Start a new chat')}
              </TooltipContent>
            </Tooltip>
          )
        }
        line={
          isMarker ? null : line || description || fold || upNextNew > 0 || hostPill || offline ? (
            <BotRowLineView
              line={line}
              fallback={description}
              unread={isUnread}
              now={now}
              down={down}
              leading={hostPill}
              trailing={
                upNextNew > 0 && !offline ? (
                  <BotUpNextCount
                    count={upNextNew}
                    onReveal={() => {
                      openBotFromSidebar(bot, () => {
                        onOpen()
                        revealBotUpNext(bot.id)
                      })
                    }}
                  />
                ) : null
              }
            />
          ) : null
        }
        trailing={
          fold ? (
            <BotRowFoldToggle
              botName={bot.name}
              fold={fold}
              working={!offline && status === 'working'}
            />
          ) : null
        }
        hoverDetails={(keyboardFocus) => (
          <BotHoverDetails
            bot={bot}
            details={details}
            windowKey={windowMarkerKey}
            showHostOnFocus={keyboardFocus}
            onOpenHome={() => {
              if (windowMarkerKey) {
                void focusWindowByKey(windowMarkerKey).catch((error: unknown) => {
                  console.warn('[ownership] Focus bot window failed:', error)
                })
                return
              }
              openBotHomePanelFromSidebar(bot, onOpen)
            }}
          />
        )}
        menuHeader={
          <BotRowWindowMenuItems
            bot={bot}
            home={home}
            windowKey={windowMarkerKey}
            offline={offline}
          />
        }
        menuItems={
          shared ? null : (
            <BotRowMenuItems
              bot={bot}
              home={home}
              offline={offline}
              onShare={sharingOffered ? () => setSharing('people') : undefined}
            />
          )
        }
        menuFooter={shared ? null : <BotRowMenuFooter bot={bot} offline={offline} />}
        selection={selection}
      />
      {sharing === 'people' ? (
        <BotTeamShareDialogHost bot={bot} onClose={() => setSharing(null)} />
      ) : null}
    </>
  )
}

// Each row open; a fallback Home open still in flight yields to any later sidebar open.
let rowOpenClick = 0

function startSidebarBotOpen(bot: Bot, onOpened: () => void, current?: () => boolean): void {
  void openBotWorkspace(bot, current ? { current } : undefined)
    .then((opened) => {
      if (opened) {
        onOpened()
      }
    })
    .catch((error: unknown) => {
      toast.error(botErrorMessage(error))
    })
}

/** Opens the bot's workspace on its last active tab (falling back to Home if none); `onOpened` runs once opened. */
export function openBotFromSidebar(bot: Bot, onOpened: () => void): boolean {
  endSharedBotPendingOpen()
  rowOpenClick += 1
  const home = folderWorkspaceKey(bot.folderWorkspaceId)
  if (routeWorkspaceSelectionToOwner(home, bot.hostId)) {
    return false
  }
  const active = useAppStore.getState().activeWorktreeId
  // Clicking the agent's row while viewing a teammate's workspace leaves the view (settling unsaved edits first).
  if (active && isPersonWorkspaceKey(active) && homeOfPersonWorkspace(active) === home) {
    const click = rowOpenClick
    endTeammateView(home, 'agent-row', () => {
      startSidebarBotOpen(bot, onOpened, () => click === rowOpenClick)
    })
    return true
  }
  // A shared agent its host hasn't listed has no home to open yet: it opens once listed.
  if (rememberSharedBotOpen(bot, (listed, current) => openBotWorkspace(listed, { current }))) {
    onOpened()
    return true
  }
  const click = rowOpenClick
  startSidebarBotOpen(bot, onOpened, () => click === rowOpenClick)
  return true
}

export function openBotHomePanelFromSidebar(bot: Bot, onOpened: () => void): void {
  openBotFromSidebar(bot, () => {
    onOpened()
    revealBotHome()
  })
}

/** A paired server's bot: a glyph on its second line, the server's name in its tooltip, so the
 *  line keeps its width for what the bot is doing. */
function BotRowHostIcon({ label }: { label: string }): React.JSX.Element {
  const t = useTranslate()
  const tip = t('bots.row.runsOn', 'Runs on {{host}}', { host: label })
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span role="img" aria-label={tip} className="flex shrink-0 items-center">
          <Server className="size-3" aria-hidden="true" />
        </span>
      </TooltipTrigger>
      <TooltipContent side="bottom">{tip}</TooltipContent>
    </Tooltip>
  )
}

function BotRowFoldToggle({
  botName,
  fold,
  working
}: {
  botName: string
  fold: BotRowFold
  /** The bot itself is working: the row's working mark sits here, on the strip. */
  working: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const statusId = useId()
  const { folded, counts } = fold
  const live = folded ? botFoldLiveStatus(counts) : null
  // One mark: a folded workspace's ask outranks the bot's own work, which outranks the rest.
  const mark = live === 'permission' ? live : working ? 'working' : live
  const label = folded
    ? t('bots.chats.unfold', 'Unfold {{name}}', { name: botName })
    : t('bots.chats.fold', 'Fold {{name}}', { name: botName })
  return (
    // The row's whole right edge, top to bottom, so it is easy to hit; a folded summary widens it
    // leftward.
    <button
      type="button"
      className={cn(
        FOLD_TOGGLE_CLASS,
        // Negative margins cancel the row's padding so the strip spans its full height and right
        // edge; the row's rounded overflow clips its corners.
        '-mt-1.25 -mr-1.5 -mb-1.25 min-w-10 gap-0.5 self-stretch rounded-none px-1.5 text-xs tabular-nums',
        'focus-visible:ring-2 focus-visible:ring-inset',
        // A narrow row keeps more width for the name and time where a pointer can hover: a compact
        // strip, still a 24px target, whose size never changes, so hover and focus never move the
        // row's text. Touch keeps the full strip.
        'can-hover:pointer-fine:@max-[15rem]/bot-row:min-w-6 can-hover:pointer-fine:@max-[15rem]/bot-row:px-1'
      )}
      aria-label={label}
      aria-describedby={mark === 'working' ? statusId : undefined}
      aria-expanded={!folded}
      onClick={(event) => {
        event.stopPropagation()
        fold.onToggle()
      }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      {/* Folded, only its most urgent live workspace's status: a bare count of every workspace it
          ever made said nothing at a glance. Folded or not, the bot's own work shows here too. */}
      {mark === 'working' ? (
        <span id={statusId} className="sr-only">
          {getWorktreeStatusLabel(mark)}
        </span>
      ) : null}
      {mark ? (
        <span className="flex items-center">
          <StatusIndicator status={mark} showTooltip={false} />
        </span>
      ) : null}
      <span className="flex size-4 items-center justify-center">
        <ChevronDown
          className={cn(
            'size-3.5 transition-transform',
            folded
              ? '-rotate-90'
              : "can-hover:opacity-0 group-hover/bot-row:opacity-100 [[class~='group/bot-row']:has(:focus-visible)_&]:opacity-100"
          )}
        />
      </span>
    </button>
  )
}
