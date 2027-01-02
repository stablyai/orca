import React, { useEffect } from 'react'
import { Server } from 'lucide-react'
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
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import {
  homeOfPersonWorkspace,
  isPersonWorkspaceKey
} from '../../../../../../shared/workspace/identity/person-workspace-key'
import { useAppStore } from '@/store'
import { toast } from 'sonner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { isOthersBot, othersBotText } from '@/lib/bots/others-bot'
import { useBotUpNextUnseen } from '@/lib/bot-up-next-unseen'
import type { Bot } from '../../../../../../shared/bot-types'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
import { botErrorMessage } from '../../core/bot-presentation'
import {
  botFoldLiveStatus,
  type BotWorkspaceLiveCounts
} from '../../../../../../shared/bots/sidebar/bot-sidebar-workspaces'
import { BotAvatar } from '../../avatars/BotAvatar'
import { BotNeedsYouBadge } from '../../needs-you/BotNeedsYouBadge'
import { BotFolderNeedsYou } from '../../needs-you/BotFolderNeedsYou'
import { BotActivityAge, BotRowLineView } from './BotRowActivityLine'
import { BotRowMenuFooter, BotRowMenuItems, SharedBotRowMenuFooter } from './BotRowContextMenu'
import { BotRowWindowMenuItems } from './BotRowWindowMenuItems'
import { BotSidebarRow, type BotSidebarRowSelection } from './BotSidebarRow'
import { revealBotHome } from '../../needs-you/BotHoverNeedsYou'
import { BotHoverDetails, useBotRowDetails } from './BotHoverDetails'
import { usageLimitStopBadgeTip } from '../../core/BotUsageLimitMark'
import { BotUpNextCount } from '../../automations/BotUpNextCount'
import { useBotAccess } from '@/lib/bots/use-bot-member-limit'
import { setBotPurpose } from '../../create/bot-purpose-cache'
import { botSidebarEntryKey } from '../../hosts/bot-sidebar-entry-keys'
import { BotShareMark, useBotShareLine } from '../../sharing/BotShareMark'
import {
  dialSharedBotHostNow,
  useSharedBotHostOf
} from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { BotTeamShareDialogHost } from '../../team-share/BotTeamShareDialogHost'
import { useBotPanelSharing } from '../../team-share/use-bot-panel-sharing'
import { BotHostOriginBadge, type BotHostOriginBadgeInfo } from '../hosts/BotHostOriginBadge'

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
  /** Its live asks as the list counts them; left out, whether its own status asks. */
  asks?: number
  /** Its workers in workspaces that aren't its own, as the list counts them. */
  elsewhere?: BotWorkspaceLiveCounts
  /** Opens its next pending decision from its Needs you badge; left out, the badge only counts. */
  onReview?: (bot: Bot) => void
  /** Subtle host badge shown in flat/recent-sorted/pinned multi-host views. */
  hostBadge?: BotHostOriginBadgeInfo | null
  /** Suppresses the legacy server icon when the enclosing host section or filter already names the host. */
  hideHostOrigin?: boolean
}

const NO_LIVE_WORKSPACES: BotWorkspaceLiveCounts = { permission: 0, working: 0 }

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
  selection,
  asks,
  elsewhere,
  onReview,
  hostBadge = null,
  hideHostOrigin = false
}: BotRowProps): React.JSX.Element {
  const isMarker = Boolean(windowMarkerKey)
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const details = useBotRowDetails(bot, home, { skipHostReads: isMarker, asks, elsewhere })
  const {
    workspaceId,
    status,
    hostLabel,
    down,
    offline,
    description,
    line,
    quietLine,
    limit,
    now
  } = details
  const isUnread = home.isUnread && !offline
  const upNextNew = useBotUpNextUnseen(isMarker ? null : bot)
  const needsYou = offline ? 0 : details.attentionCount
  const age =
    !isMarker && !offline && line?.kind === 'activity' && line.at !== null ? (
      <BotActivityAge at={line.at} />
    ) : null
  const shareLine = useBotShareLine(bot)
  const pendingOpen = useSharedBotPendingOpen()
  const opening = !isMarker && pendingOpen?.hostId === bot.hostId && pendingOpen.botId === bot.id
  const access = useBotAccess(bot)
  const sharedHost = useSharedBotHostOf(bot.hostId)
  const others = othersBotText(t, bot)
  const showsUpNext = upNextNew > 0 && !offline
  const hostPill = hostBadge ? (
    <BotHostOriginBadge badge={hostBadge} />
  ) : !hideHostOrigin && hostLabel && access === 'owner' ? (
    <BotRowHostIcon label={hostLabel} />
  ) : null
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
        dimmed={bot.paused || offline}
        actionsDisabled={offline || access === 'use'}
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
        age={needsYou ? null : age}
        needsYou={
          needsYou ? (
            onReview ? (
              <BotFolderNeedsYou
                name={bot.name}
                count={needsYou}
                tooltip={false}
                onPress={() => onReview(bot)}
              />
            ) : (
              <BotNeedsYouBadge count={needsYou} />
            )
          ) : null
        }
        line={
          sharedHost?.ended || others ? (
            <span className="min-w-0 truncate text-xs leading-4 text-muted-foreground">
              {others ?? t('bots.row.noLongerShared', 'No longer shared')}
            </span>
          ) : (
              isMarker
                ? bot.paused && !offline
                : line || description || fold || upNextNew > 0 || hostPill || offline
            ) ? (
            <BotRowLineView
              line={line?.kind === 'needYouElsewhere' && line.count <= needsYou ? quietLine : line}
              fallback={description}
              unread={isUnread}
              now={now}
              down={down}
              leading={isMarker ? null : hostPill}
            />
          ) : null
        }
        lineEnd={showsUpNext ? <BotUpNextCount count={upNextNew} /> : null}
        foldedStatus={
          offline
            ? null
            : botFoldLiveStatus(
                isMarker
                  ? windowMarkerCounts
                  : fold?.folded
                    ? fold.counts
                    : (elsewhere ?? NO_LIVE_WORKSPACES)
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
          <BotRowWindowMenuItems
            bot={bot}
            home={home}
            windowKey={windowMarkerKey}
            offline={offline}
          />
        }
        menuItems={
          access === 'use' ? null : (
            <BotRowMenuItems
              bot={bot}
              home={home}
              offline={offline}
              onShare={
                access === 'owner' && sharingOffered ? () => setSharing('people') : undefined
              }
            />
          )
        }
        menuFooter={
          access === 'owner' ? (
            <BotRowMenuFooter bot={bot} offline={offline} />
          ) : (
            <SharedBotRowMenuFooter bot={bot} />
          )
        }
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
  if (isOthersBot(bot)) {
    return false
  }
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
    revealBotHome(bot)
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
