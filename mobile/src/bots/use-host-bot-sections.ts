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
  rows: readonly Worktree[]
  collapsedGroups: ReadonlySet<string>
  sortBy: WorkspaceSortBy
  repoHostIdByRepoId: ReadonlyMap<string, ExecutionHostId>
  search: string
  showPaused: boolean
  lastVisited: LastVisitedWorktreeOnHost | null
  lineageStores: MobileLineageStores
}): HostBotSections {
  const {
    listings,
    rows,
    collapsedGroups,
    sortBy,
    repoHostIdByRepoId,
    search,
    showPaused,
    lastVisited
  } = args
  const chatInputs = useHostBotChatListInputs({
    client: args.client,
    pairedHostId: args.hostId,
    hostCapabilities: args.hostCapabilities,
    listings,
    collapsedGroups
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
    search.trim() !== '' &&
    listings.some(
      (listing) =>
        listing.kind === 'listed' &&
        listing.hostId === LOCAL_EXECUTION_HOST_ID &&
        listing.bots.length > 0
    )
  const purposes = useBotPurposes(searchesOwnBots && args.connected ? args.client : null)
  const sections = useMemo(
    () =>
      buildHostBotSections(
        {
          rows,
          listings,
          collapsedGroups,
          sortBy,
          repoHostIdByRepoId,
          search,
          showPaused,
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
      collapsedGroups,
      sortBy,
      repoHostIdByRepoId,
      search,
      showPaused,
      purposes,
      lastVisited,
      args.lineageStores,
      chatInputs,
      t,
      now
    ]
  )
  usePublishedBotStatuses(args.hostId, listings, sections.sections)
  return sections
}
