import { useMemo, useSyncExternalStore } from 'react'
import { getWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import { unifiedSidebarView } from '#shared/settings/unified-sidebar-view'
import { useShallow } from '@/store/shallow'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useIsWorktreePickingSendTarget } from '../../workspace-card/activity/use-worktree-agent-send-targets'
import { useWorktreeAgentExpansionState } from '../../workspace-card/activity/worktree-card-agents-expansion-state'
import type { WorktreeCardController } from '../../workspace-card/controller/use-worktree-card-controller'
import type { SidebarThread } from '../thread-record'
import {
  earlierCardKey,
  subscribeCardTerminals,
  subscribeEarlierThreads,
  useUnifiedThreads,
  type CardThreads
} from './unified-threads-store'

const paused = () => () => {}
const NONE: readonly SidebarThread[] = []
const noRows = () => NONE

/** The rows a card draws under its agents, or null when it has none; always null while the Unified sidebar is off. */
export function useCardThreadRows(card: WorktreeCardController): CardThreads | null {
  const { worktree } = card
  const identity = getWorktreeHostIdentity(worktree)
  const { showTerminals, showClosedThreads } = useAppStoreKey(
    'settings',
    useShallow((settings) => {
      const view = unifiedSidebarView(settings)
      return {
        showTerminals: view?.plainTerminals === true,
        showClosedThreads: view?.closedThreads === true
      }
    })
  )
  const listed =
    !card.affiliateListMode &&
    !card.compactLine &&
    !card.windowMarkerOwnerKey &&
    !card.windowMarkerLabel
  const current =
    listed &&
    showClosedThreads &&
    !card.compactCards &&
    card.showInlineAgentList &&
    card.isActive &&
    card.activeSurfaceVariant === 'primary' &&
    // Its open threads look closed while the host is away.
    !card.isRuntimeDisconnected &&
    !card.isSshDisconnected
  const readTerminals = useShallow<void, readonly SidebarThread[]>(
    () => useUnifiedThreads.getState().terminalsByWorkspace.get(identity) ?? NONE
  )
  const readEarlier = useShallow<void, readonly SidebarThread[]>(
    () =>
      useUnifiedThreads.getState().earlier.get(earlierCardKey(identity, worktree.repoId)) ?? NONE
  )
  const terminals = useSyncExternalStore(
    listed && showTerminals ? subscribeCardTerminals : paused,
    listed && showTerminals ? readTerminals : noRows
  )
  const earlier = useSyncExternalStore(
    current ? subscribeEarlierThreads : paused,
    current ? readEarlier : noRows
  )
  const hasRows = terminals.length > 0 || earlier.length > 0

  const drawsAgents =
    card.showInlineAgentList && !card.compactCards && card.inlineAgentRows.length > 0
  const canFold =
    hasRows &&
    drawsAgents &&
    card.agentActivityDisplayMode === 'compact' &&
    (card.newCardStyleV2 ||
      card.inlineAgentRows.filter((row) => row.lineage?.parentPaneKey === undefined).length > 1)
  const { compactRootListExpanded } = useWorktreeAgentExpansionState(
    worktree.id,
    worktree.hostId,
    canFold
  )
  const pickingSendTarget = useIsWorktreePickingSendTarget(worktree.id, canFold)
  // These rows belong to the agent list, so folding it folds them too.
  const folded = canFold && !pickingSendTarget && !compactRootListExpanded
  const agents = !drawsAgents
    ? 'none'
    : canFold && !card.newCardStyleV2 && !pickingSendTarget
      ? 'panel'
      : 'list'
  return useMemo(
    () => (hasRows && !folded ? { terminals, earlier, agents } : null),
    [hasRows, folded, terminals, earlier, agents]
  )
}
