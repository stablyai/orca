import { useMemo, useState, useSyncExternalStore } from 'react'
import { useAppStore } from '@/store'
import { selectBotsEnabled } from '@/lib/bots-enabled'
import type { AppState } from '@/store/types'
import { createAgentStatusEpochSelector } from '@/lib/agent-status/evidence/agent-status-epoch-selector'
import { getAgentStatusEpochNow } from '@/lib/agent-status/evidence/agent-status-epoch-clock'
import { readBots, subscribeToBotChanges } from '@/lib/bot-catalog-snapshot'
import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { isBotWorkspaceId, selectBotWorkspaceIdsKey } from './activity-inbox-bot-workspace'
import {
  hasActivityInboxAgentAttention,
  hasActivityInboxBotAttention,
  readActivityInboxBotKeys,
  subscribeToBotAttention
} from './activity-inbox'
import { useLiveAccessRequests } from './use-live-access-requests'
import { botsWithItemMarkedUnread } from './activity-inbox-bot-item-marks'
import { useBotItemMarkOverlayVersion } from '@/lib/bot-item-marks-for-bot'
import { recomputeOn } from '@/lib/recompute-on'
import {
  areListedUnreadMarksLit,
  readListedUnreadRevision,
  subscribeListedUnread
} from './activity-inbox-listed-unread'

// Same-turn heartbeats keep the epoch, so they never rerun the scan; turn and freshness changes bump it.
const createAgentAttentionSelector = () =>
  createAgentStatusEpochSelector(
    (
      state: AppState,
      migrationUnsupportedByPtyId: AppState['migrationUnsupportedByPtyId'],
      acknowledgedAgentsByPaneKey: AppState['acknowledgedAgentsByPaneKey'],
      activityClearedAtByPaneKey: AppState['activityClearedAtByPaneKey'],
      runtimeAgentOrchestrationByPaneKey: AppState['runtimeAgentOrchestrationByPaneKey'],
      // Closing a tab can drop a pane's row without a status write.
      _rowOwnersRevision: number,
      ptyIdsByTabId: AppState['ptyIdsByTabId'],
      // Empty without bots. Only changes when the set of bot-owned workspaces changes.
      botWorkspaceKey: string
    ) =>
      hasActivityInboxAgentAttention(
        {
          agentStatusByPaneKey: state.agentStatusByPaneKey,
          migrationUnsupportedByPtyId,
          acknowledgedAgentsByPaneKey,
          activityClearedAtByPaneKey,
          runtimeAgentOrchestrationByPaneKey,
          ptyIdsByTabId
        },
        getAgentStatusEpochNow(state.agentStatusEpoch),
        botWorkspaceKey ? (worktreeId) => isBotWorkspaceId(state, readBots(), worktreeId) : null
      )
  )

// Unrelated store writes keep the marks map, so they never rescan it. A watermark host's bot reads its own record,
// which moves with the catalog and this window's sends (`hostMarks`: both, as one value).
function createMarkedUnreadSelector() {
  let lastMarks: AppState['botItemActivityMarks'] | null = null
  let lastKeys: string | null = null
  let lastHostMarks: unknown = null
  let last = ''
  return (
    marks: AppState['botItemActivityMarks'],
    countedBotKeys: string,
    hostMarks: unknown
  ): string => {
    if (marks !== lastMarks || countedBotKeys !== lastKeys || hostMarks !== lastHostMarks) {
      lastMarks = marks
      lastKeys = countedBotKeys
      lastHostMarks = hostMarks
      last = botsWithItemMarkedUnread(
        marks,
        new Set(countedBotKeys ? countedBotKeys.split('\u0001') : [])
      ).join('\u0001')
    }
    return last
  }
}

export type ActivityInboxAttention = {
  /** An agent waits on you, or has an outcome you haven't read. */
  agents: boolean
  /** A bot's Needs you holds something new to you, or an access request waits on your decision. */
  bots: boolean
  /** The counted bots with an item re-marked unread, as one key; empty for none. The rail reads their lists while
   *  any is, so a mark on a snoozed or stale item alone lets the dot go out. */
  unreadMarkBotKeys: string
}

/** What the Activity inbox has for you. Reads only what the renderer already holds; never fetches. */
export function useActivityInboxAttention(): ActivityInboxAttention {
  const [selectAgentAttention] = useState(createAgentAttentionSelector)
  const allBots = useSyncExternalStore(subscribeToBotChanges, readBots)
  const botsEnabled = useAppStore(selectBotsEnabled)
  const bots = botsEnabled && allBots.length > 0 ? allBots : null
  // Primitive key of bot-owned workspaces only, so unrelated worktree updates never re-scan panes.
  const botWorkspaceKey = useAppStoreWithHostStatuses((s, statuses) =>
    bots ? selectBotWorkspaceIdsKey(s, statuses, bots) : ''
  )
  const agents = useAppStore((state) =>
    selectAgentAttention(
      state,
      state.migrationUnsupportedByPtyId,
      state.acknowledgedAgentsByPaneKey,
      state.activityClearedAtByPaneKey,
      state.runtimeAgentOrchestrationByPaneKey,
      state.agentStatusByPaneKey.projection.rowOwnersRevision(),
      state.ptyIdsByTabId,
      botWorkspaceKey
    )
  )
  // Never useBots(): it would start a bots.list. The snapshot notifies only when its lists change.
  const botTasks = useSyncExternalStore(subscribeToBotAttention, () =>
    hasActivityInboxBotAttention(botsEnabled)
  )
  // An item you re-marked unread is news again, though the bot's seen cursor has passed it; only for a bot
  // the inbox lists, as botTasks counts.
  const [selectMarkedUnread] = useState(createMarkedUnreadSelector)
  const countedBotKeys = useSyncExternalStore(subscribeToBotChanges, () =>
    readActivityInboxBotKeys(botsEnabled)
  )
  const overlayVersion = useBotItemMarkOverlayVersion()
  // One value for the catalog and this window's sends, new when either moves.
  const hostMarks = useMemo(
    () => recomputeOn([allBots, overlayVersion], () => ({})),
    [allBots, overlayVersion]
  )
  const unreadMarkBotKeys = useAppStore((state) =>
    selectMarkedUnread(state.botItemActivityMarks, countedBotKeys, hostMarks)
  )
  // An Unread mark lights the dot while it is on a row the dot counts, or until its bot's list says (undefined).
  const listedRevision = useSyncExternalStore(subscribeListedUnread, readListedUnreadRevision)
  const marksLit = useMemo(
    () => recomputeOn([listedRevision], () => areListedUnreadMarksLit(unreadMarkBotKeys)),
    [unreadMarkBotKeys, listedRevision]
  )
  // A request is a to-do: it lights the dot until it is decided or expires.
  const access = useLiveAccessRequests().length > 0
  return {
    agents,
    bots: botsEnabled && (botTasks || marksLit || access),
    unreadMarkBotKeys: botsEnabled ? unreadMarkBotKeys : ''
  }
}
