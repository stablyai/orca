import { BotTileMenuItems } from './BotTileMenuItems'
import { useBotTileState } from './bot-tile-state'
import { botTileLeaves } from '../../../../shared/bots/bot-tile-layout'
import React, { useEffect } from 'react'
import { Columns2, Server } from 'lucide-react'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { openBotWorkspace, updateBot } from '@/lib/bot-catalog'
import { routeWorkspaceSelectionToOwner } from '@/lib/workspace/ownership/window-ownership-client'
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
import { toast } from 'sonner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useBotUpNextUnseen } from '@/lib/bot-up-next-unseen'
import type { Bot } from '../../../../shared/bot-types'
import type { WorktreeStatus } from '../../../../shared/worktree/row-display/worktree-status-rollup'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import { botErrorMessage } from './bot-presentation'
import {
  botFoldLiveStatus,
  type BotWorkspaceLiveCounts
} from '../../../../shared/bots/bot-sidebar-workspaces'
import { BotAvatar } from './avatars/BotAvatar'
import { BotActivityAge, BotRowLineView } from './BotRowActivityLine'
import { BotRowMenuFooter, BotRowMenuItems } from './BotRowContextMenu'
import { BotRowWindowMenuItems } from './BotRowWindowMenuItems'
import { BotSidebarRow, type BotSidebarRowSelection } from './BotSidebarRow'
import { revealBotHome } from './BotHoverNeedsYou'
import { BotHoverDetails, useBotRowDetails } from './BotHoverDetails'
import { usageLimitStopBadgeTip } from './BotUsageLimitMark'
import { BotUpNextCount } from './BotUpNextCount'
import { setBotPurpose } from './create/bot-purpose-cache'
import { botSidebarEntryKey } from './bot-sidebar-entry-keys'
import { BotShareMark, useBotShareLine } from './sharing/BotShareMark'
import {
  dialSharedBotHostNow,
  useSharedBotHostOf
} from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { BotTeamShareDialogHost } from './team-share/BotTeamShareDialogHost'
import { useBotPanelSharing } from './team-share/use-bot-panel-sharing'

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
  /** The marker row's workspaces, which it cannot unfold to show. */
  windowMarkerCounts?: BotWorkspaceLiveCounts
  /** The Bots section's reorder: this row is where a drag starts. */
  dragHandle?: boolean
  beginRename?: boolean
  onBeginRenameConsumed?: () => void
  selection?: BotSidebarRowSelection
}

const NO_LIVE_WORKSPACES: BotWorkspaceLiveCounts = { permission: 0, working: 0 }

/** One mark: a folded workspace's ask outranks the bot's own work, which outranks the rest. The
 *  picture already shows the bot's own ask. */
function botRowEndMark(folded: BotWorkspaceLiveCounts, status: WorktreeStatus | null) {
  const live = botFoldLiveStatus(folded)
  if (live === 'permission') {
    return status === 'permission' ? null : live
  }
  return status === 'working' ? status : live
}

export function BotRow({
  bot,
  home,
  isActive,
  onOpen,
  fold = null,
  windowMarkerKey = null,
  windowMarkerCounts = NO_LIVE_WORKSPACES,
  dragHandle = false,
  beginRename = false,
  onBeginRenameConsumed,
  selection
}: BotRowProps): React.JSX.Element {
  const tiles = useBotTileState()
  const inSplit =
    !isActive &&
    botTileLeaves(tiles.root).length > 1 &&
    botTileLeaves(tiles.root).some((leaf) => leaf.botId === bot.id && leaf.hostId === bot.hostId)
  const isMarker = Boolean(windowMarkerKey)
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const details = useBotRowDetails(bot, home, { skipHostReads: isMarker })
  const { workspaceId, status, hostLabel, down, offline, description, line, limit, now } = details
  const isUnread = home.isUnread && !offline
  const upNextNew = useBotUpNextUnseen(isMarker ? null : bot)
  const age =
    !isMarker && !offline && line?.kind === 'activity' && line.at !== null ? (
      <BotActivityAge at={line.at} />
    ) : null
  const shareLine = useBotShareLine(bot)
  const pendingOpen = useSharedBotPendingOpen()
  const opening = !isMarker && pendingOpen?.hostId === bot.hostId && pendingOpen.botId === bot.id
  // A teammate's agent: its owner's computer runs it, named by the share mark, and only the owner manages it.
  const shared = useSharedBotHostOf(bot.hostId) !== null
  const showsUpNext = upNextNew > 0 && !offline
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
    openBotFromSidebar(bot, onOpen)
  }
  const { sharing, setSharing, sharingOffered } = useBotPanelSharing()
  return (
    <>
      <BotSidebarRow
        entryKey={purposeKey}
        avatar={<BotAvatar bot={bot} className="size-8 rounded-md text-sm" />}
        name={bot.name}
        nameMark={shareLine ? <BotShareMark line={shareLine} /> : null}
        windowBadge={
          isMarker && windowMarkerKey ? (
            <WindowMarkerBadge windowKey={windowMarkerKey} variant="icon" />
          ) : inSplit ? (
            <Columns2
              className="size-3 text-muted-foreground"
              aria-label={t('bots.tiles.visibleInSplit', 'Visible in split')}
            />
          ) : null
        }
        windowMarkerKey={windowMarkerKey}
        windowMarkerStatus={isMarker && !offline ? botRowEndMark(windowMarkerCounts, status) : null}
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
        line={
          isMarker ? null : line || description || fold || upNextNew > 0 || hostPill || offline ? (
            <BotRowLineView
              line={line}
              fallback={description}
              unread={isUnread}
              now={now}
              down={down}
              leading={hostPill}
            />
          ) : null
        }
        lineEnd={showsUpNext ? <BotUpNextCount count={upNextNew} /> : null}
        mark={
          isMarker
            ? null
            : botRowEndMark(
                fold?.folded ? fold.counts : NO_LIVE_WORKSPACES,
                offline ? null : status
              )
        }
        fold={fold ? { open: !fold.folded, name: bot.name, onToggle: fold.onToggle } : null}
        hoverDetails={(keyboardFocus) => (
          <BotHoverDetails
            bot={bot}
            details={details}
            windowKey={windowMarkerKey}
            showHostOnFocus={keyboardFocus}
            onOpenHome={() => openBotHomePanelFromSidebar(bot, onOpen)}
          />
        )}
        menuHeader={
          <>
            <BotTileMenuItems bot={bot} />
            <BotRowWindowMenuItems
              bot={bot}
              home={home}
              windowKey={windowMarkerKey}
              offline={offline}
            />
          </>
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
  dialSharedBotHostNow(bot.hostId)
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
