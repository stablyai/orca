import { useEffect, useMemo, useState } from 'react'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { WorkspaceSortBy } from '../../../src/shared/workspace-view/workspace-view-options'
import type { Worktree } from '../worktree/workspace-list/workspace-list-types'
import type { MobileLineageStores } from '../worktree/agent-lineage/mobile-workspace-lineage'
import type { LastVisitedWorktreeOnHost } from '../worktree/row-presentation/host-list-highlight'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import {
  buildHostBotSections,
  type HostBotListing,
  type HostBotSections
} from './host-bot-sections'
import { earliestBotHomeAgentFreshness } from './host-bot-freshness'
import { drawBotRow } from './host-bot-row-draw'
import { useBotPurposes } from './use-bot-purposes'
import { useHostBotChatListInputs } from './use-host-bot-chat-trees'
import { usePublishedBotStatuses } from './use-published-bot-statuses'
import { hostBotFoldKey } from './host-bot-fold-key'
import { HOST_BOTS_PAUSED_OPEN_KEY, useHostBotListOpens } from './host-bot-list-opens-store'
import { useSlowPendingKeys } from '../host-screen/workspace-list/use-slow-pending-keys'

const BOTS_LOADING_DELAY_MS = 200
const NO_PENDING_KEYS: ReadonlySet<string> = new Set()

// setTimeout's longest delay. A deadline past it waits again from the rebuild it causes.
const MAX_FRESHNESS_WAIT_MS = 2 ** 31 - 1

/** The host list's Bots section, drawn from every host's bots, their chats and the list's search. */
export function useHostBotSections(args: {
  client: RpcClient | null
  /** The paired host answers; a search's purpose read waits for it, and reads again after a reconnect. */
  connected: boolean
  hostId: string | undefined
  hostCapabilities: readonly string[]
  listings: readonly HostBotListing[]
  /** First bot reads or relay discovery are still in flight for this screen. */
  loading?: boolean
  /** Relay discovery completed with no fresh snapshot for this connection. */
  discoveryFailed?: boolean
  rows: readonly Worktree[]
  collapsedGroups: ReadonlySet<string>
  sortBy: WorkspaceSortBy
  repoHostIdByRepoId: ReadonlyMap<string, ExecutionHostId>
  search: string
  showPaused: boolean
  lastVisited: LastVisitedWorktreeOnHost | null
  lineageStores: MobileLineageStores
  paused?: boolean
}): HostBotSections {
  const {
    listings,
    loading = false,
    discoveryFailed = false,
    rows,
    collapsedGroups,
    sortBy,
    repoHostIdByRepoId,
    search,
    showPaused,
    lastVisited,
    paused = false
  } = args
  const loadingKey = `bots:loading:${args.hostId ?? ''}`
  const pendingLoadingKeys = useMemo(
    () => (loading && !paused ? new Set([loadingKey]) : NO_PENDING_KEYS),
    [loading, paused, loadingKey]
  )
  const showLoading = useSlowPendingKeys(pendingLoadingKeys, BOTS_LOADING_DELAY_MS).has(loadingKey)
  const opens = useHostBotListOpens(args.hostId)
  const pausedOpen = opens.has(HOST_BOTS_PAUSED_OPEN_KEY)
  const searching = search.trim() !== ''
  const folds = useMemo(
    () => phoneBotFolds(collapsedGroups, listings, searching ? null : opens),
    [collapsedGroups, listings, searching, opens]
  )
  const chatInputs = useHostBotChatListInputs({
    client: args.client,
    pairedHostId: args.hostId,
    hostCapabilities: args.hostCapabilities,
    listings,
    opens,
    pausedOpen,
    paused
  })
  const t = useMobileTranslation()
  // A quiet home agent leaves Needs you on its own. The list redraws when that freshness ends.
  const [now, setNow] = useState(() => Date.now())
  const freshnessAt = useMemo(() => earliestBotHomeAgentFreshness(rows, now), [rows, now])
  useEffect(() => {
    if (freshnessAt === null) {
      return
    }
    const wait = Math.min(Math.max(freshnessAt - Date.now(), 0), MAX_FRESHNESS_WAIT_MS)
    const timer = setTimeout(() => setNow(Date.now()), wait)
    return () => clearTimeout(timer)
  }, [freshnessAt])
  // Read again each time a search over this computer's bots starts, as the desktop's does, so an edited purpose matches.
  const searchesOwnBots =
    searching &&
    listings.some(
      (listing) =>
        listing.kind === 'listed' &&
        listing.hostId === LOCAL_EXECUTION_HOST_ID &&
        listing.bots.length > 0
    )
  const purposes = useBotPurposes(searchesOwnBots && args.connected && !paused ? args.client : null)
  const sections = useMemo(
    () =>
      buildHostBotSections(
        {
          rows,
          listings,
          loading: loading && !paused,
          showLoading,
          discoveryFailed: discoveryFailed && !paused,
          collapsedGroups: folds,
          sortBy,
          repoHostIdByRepoId,
          search,
          showPaused,
          pausedOpen,
          purposes,
          drawRow: drawBotRow(lastVisited),
          lineageStores: args.lineageStores,
          ...chatInputs,
          t
        },
        now
      ),
    [
      rows,
      listings,
      loading,
      paused,
      showLoading,
      discoveryFailed,
      folds,
      sortBy,
      repoHostIdByRepoId,
      search,
      showPaused,
      pausedOpen,
      purposes,
      lastVisited,
      args.lineageStores,
      chatInputs,
      t,
      now
    ]
  )
  usePublishedBotStatuses(args.hostId, listings, sections.sections, paused)
  return sections
}

/** The list's folds with each bot's the phone's own: folded until opened here, open while searching. */
function phoneBotFolds(
  collapsedGroups: ReadonlySet<string>,
  listings: readonly HostBotListing[],
  opens: ReadonlySet<string> | null
): ReadonlySet<string> {
  const folds = new Set(collapsedGroups)
  for (const listing of listings) {
    if (listing.kind !== 'listed') {
      continue
    }
    for (const bot of listing.bots) {
      const key = hostBotFoldKey(listing.hostId, bot.folderWorkspaceId)
      if (opens && !opens.has(key)) {
        folds.add(key)
      } else {
        folds.delete(key)
      }
    }
  }
  return folds
}
