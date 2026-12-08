import { useMemo } from 'react'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { Worktree } from '../worktree/workspace-list/workspace-list-types'
import type { MobileLineageStores } from '../worktree/agent-lineage/mobile-workspace-lineage'
import type { LastVisitedWorktreeOnHost } from '../worktree/row-presentation/host-list-highlight'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import {
  buildHostBotSections,
  type HostBotListing,
  type HostBotSections
} from './host-bot-sections'
import { drawBotRow } from './host-bot-row-draw'
import { useBotPurposes } from './use-bot-purposes'
import { useHostBotChatListInputs } from './use-host-bot-chat-trees'
import { usePublishedBotStatuses } from './use-published-bot-statuses'
import { botSidebarEntryKey } from '../../../src/shared/bots/bot-sidebar-entry-key'
import { BOTS_GROUP_KEY } from '../../../src/shared/sidebar-list/sections/group-keys'
import { findOpenBotGroupId } from './host-bot-group-fold'
import { useClosedBotGroupThreads } from './use-closed-bot-group-threads'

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
  repoHostIdByRepoId: ReadonlyMap<string, ExecutionHostId>
  search: string
  showPaused: boolean
  lastVisited: LastVisitedWorktreeOnHost | null
  lineageStores: MobileLineageStores
}): HostBotSections {
  const { listings, rows, collapsedGroups, repoHostIdByRepoId, search, showPaused, lastVisited } =
    args
  const openKey =
    search.trim() || collapsedGroups.has(BOTS_GROUP_KEY)
      ? null
      : findOpenBotGroupId(collapsedGroups)
  const openGroup = useMemo(() => {
    if (openKey) {
      for (const listing of listings) {
        if (listing.kind === 'listed') {
          const group = listing.groups?.find(
            ({ id }) => botSidebarEntryKey({ hostId: listing.hostId, id }) === openKey
          )
          if (group) {
            return { id: group.id, hostId: listing.hostId }
          }
        }
      }
    }
    return null
  }, [listings, openKey])
  const { closedThreads } = useClosedBotGroupThreads(args.hostId, openGroup?.id, openGroup?.hostId)
  const chatInputs = useHostBotChatListInputs({
    client: args.client,
    pairedHostId: args.hostId,
    hostCapabilities: args.hostCapabilities,
    listings,
    collapsedGroups
  })
  const t = useMobileTranslation()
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
      buildHostBotSections({
        rows,
        listings,
        collapsedGroups,
        closedGroupThreads: closedThreads,
        repoHostIdByRepoId,
        search,
        showPaused,
        purposes,
        drawRow: drawBotRow(lastVisited),
        lineageStores: args.lineageStores,
        ...chatInputs,
        t
      }),
    [
      rows,
      listings,
      collapsedGroups,
      closedThreads,
      repoHostIdByRepoId,
      search,
      showPaused,
      purposes,
      lastVisited,
      args.lineageStores,
      chatInputs,
      t
    ]
  )
  usePublishedBotStatuses(args.hostId, listings, sections.statusRows)
  return sections
}
