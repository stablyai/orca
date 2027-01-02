// What a Bots row marks, worked out once: the row draws it, and its folded folder adds it up.
import { useMemo, useState } from 'react'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { createAgentStatusEpochSelector } from '@/lib/agent-status/evidence/agent-status-epoch-selector'
import { useBotHostDown, type BotHostDown } from '@/lib/bot-host-views'
import { useBotStatusWorkers } from '@/lib/bot-own-work'
import { isOthersBot, othersBotText } from '@/lib/bots/others-bot'
import {
  getSidebarWorkspaceMarkerWindowKey,
  useWindowOwnershipIndex
} from '@/lib/workspace/ownership/window-ownership-index'
import { useSharedBotHostOf } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import type { AppState } from '@/store/types'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import type { Bot } from '#shared/bot-types'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import { botGroupStatus } from '#shared/bots/groups/bot-group-status'
import { botStatusNeedsAttention } from '#shared/bots/sidebar/bot-collapsed-preview'
import {
  botFoldLiveStatus,
  type BotWorkspaceLiveCounts
} from '#shared/bots/sidebar/bot-sidebar-workspaces'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { Worktree } from '#shared/worktree/types'
import type { WorktreeStatus } from '#shared/worktree/row-display/worktree-status-rollup'
import { usageLimitStopBadgeTip, type UsageLimitStopBadgeTip } from '../../core/BotUsageLimitMark'
import { useFolderAttention, type BotAskPanes } from '../../folders/bot-folder-attention'
import { botSidebarEntryKey } from '../../hosts/bot-sidebar-entry-keys'
import { useMovedGroupStatus } from '../../home-chat/bot-feed-home-status'
import { useBotMoveRun } from '../../move/bot-move-runs'
import { useMovesBots } from '../../move/use-moves-bots'
import { useLiveWorkspaceStatuses } from '../../work/use-bot-worker-statuses'
import type { BotSidebarSelectionEntry } from '../ordering/use-bot-sidebar-selection'
import type { useBotRowLine } from './BotRowActivityLine'
import { useGroupItemCount } from './use-group-item-count'

/** A bot's workers as its folded row counts them. */
export function useBotEntryWorkerStatuses(
  bot: Bot,
  workspaces: readonly Worktree[],
  isMarker: boolean
): ReadonlyMap<string, WorktreeStatus> {
  // The fold lists every worker; its counts are the viewer's own work alone.
  const own = useBotStatusWorkers(isMarker ? null : bot, workspaces)
  return useLiveWorkspaceStatuses(useMemo(() => own.map((worktree) => worktree.id), [own]))
}

/** `foldedCounts`: its workers' live counts while no line of theirs shows. */
export function useBotRowMarks(
  bot: Bot,
  activity: Pick<
    ReturnType<typeof useBotRowLine>,
    'status' | 'limit' | 'now' | 'attentionCount' | 'unresolved' | 'retrying' | 'line'
  >,
  hostDown: BotHostDown,
  isMarker: boolean,
  foldedCounts: BotWorkspaceLiveCounts
) {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const offline = hostDown !== null || isOthersBot(bot)
  const { limit, line } = activity
  const move = useBotMoveRun(bot, useMovesBots())
  const ended = useSharedBotHostOf(bot.hostId)?.ended === true
  return {
    status: offline ? null : activity.status,
    foldedStatus: offline ? null : botFoldLiveStatus(foldedCounts),
    // The badge alone says it: its tip names the limit and when it resumes.
    stopTip:
      !isMarker && !offline && limit
        ? usageLimitStopBadgeTip(t, limit.stop, activity.now, intlLocale)
        : null,
    // Another window's row says nothing of its turns in Classic either.
    unresolved: isMarker ? null : activity.unresolved,
    retrying: isMarker ? null : activity.retrying,
    ended,
    belongsTo: othersBotText(t, bot),
    // Another window's row has words only while paused.
    moving:
      line?.kind === 'moving' && !offline && (!isMarker || bot.paused)
        ? { text: line.text, stopped: move !== undefined && 'result' in move.progress }
        : null,
    down: isMarker ? null : hostDown,
    needsYou: offline ? 0 : activity.attentionCount
  }
}

const createBotGroupStatusSelector = () =>
  createAgentStatusEpochSelector(
    (
      state: Pick<AppState, 'agentStatusByPaneKey' | 'agentStatusEpoch'>,
      group: Pick<BotGroup, 'members' | 'threads'>
    ) => botGroupStatus(group, state.agentStatusByPaneKey, Date.now())
  )

const NO_ASKS: BotAskPanes = new Map()

export function useBotGroupRowMarks(group: BotGroup, home: FolderWorkspace) {
  const hostDown = useBotHostDown(group.hostId)
  const windowMarkerKey = getSidebarWorkspaceMarkerWindowKey(
    folderWorkspaceKey(home.id),
    group.hostId,
    useWindowOwnershipIndex()
  )
  // Recompute only when agentStatusEpoch or group changes (turn/state updates and freshness ticks).
  const [selectGroupStatus] = useState(createBotGroupStatusSelector)
  const storeStatus = useAppStoreFieldsWhen(
    !hostDown && !windowMarkerKey,
    ['agentStatusByPaneKey', 'agentStatusEpoch'],
    (state) => selectGroupStatus(state, group),
    null
  )
  const movedStatus = useMovedGroupStatus(group, !hostDown && Boolean(windowMarkerKey))
  return {
    status: windowMarkerKey ? movedStatus : storeStatus,
    hostDown,
    down: windowMarkerKey ? null : hostDown,
    windowMarkerKey
  }
}

/** Its rooms waiting on you and the items its members asked there. A folder's total has those items
 *  from the member bots, so only the row adds them. */
export function useBotGroupNeedsYou(
  group: BotGroup,
  home: FolderWorkspace,
  members: readonly Bot[],
  now: number
): number {
  const entry = useMemo<BotSidebarSelectionEntry[]>(
    () => [{ id: botSidebarEntryKey(group), kind: 'group', group, home }],
    [group, home]
  )
  const { count } = useFolderAttention(entry, NO_ASKS)
  return count + useGroupItemCount(group, members, now)
}

export type BotRowMarkInput = {
  status: WorktreeStatus | null
  foldedStatus?: 'permission' | 'working' | null
  stopTip?: UsageLimitStopBadgeTip | null
  /** Its newest turn failed or couldn't be confirmed, which Classic says on the second line. */
  unresolved?: 'failed' | 'unconfirmed' | null
  /** What its turn says while its provider retries. */
  retrying?: string | null
  down?: BotHostDown
  /** It is no longer shared with this account, and listed until removed. */
  ended?: boolean
  /** Whose it still is, or what it waits for, while nothing else of it shows. */
  belongsTo?: string | null
  /** How its move to another computer stands. */
  moving?: { text: string; stopped: boolean } | null
}

/** The picture's corner in Classic: what needs you first, then the workspaces folded under it. */
export function botRowBadgeStatus({
  status,
  foldedStatus = null
}: BotRowMarkInput): WorktreeStatus | null {
  return status !== null && botStatusNeedsAttention(status) ? status : (foldedStatus ?? status)
}

export type MinimalBotMark =
  | 'down'
  | 'limit'
  | 'permission'
  | 'working'
  | 'failed'
  | 'unconfirmed'
  | 'paused'
  | null

/** The one status mark of a Minimal row. */
export function minimalBotMark(input: BotRowMarkInput): MinimalBotMark {
  if (input.belongsTo) {
    return 'paused'
  }
  if (input.down || input.ended) {
    return 'down'
  }
  if (input.stopTip) {
    return 'limit'
  }
  const status = botRowBadgeStatus(input)
  // A failed turn can still have workers running, and its words have no line here.
  if (status !== 'permission' && input.unresolved) {
    return input.unresolved
  }
  if (status === 'permission' || status === 'working') {
    return status
  }
  return status === 'inactive' ? 'paused' : null
}
