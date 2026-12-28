import { useMemo } from 'react'
import { getWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import { unifiedSidebarView } from '#shared/settings/unified-sidebar-view'
import { useShallow } from '@/store/shallow'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useIsWorktreePickingSendTarget } from '../../workspace-card/activity/use-worktree-agent-send-targets'
import { useWorktreeAgentExpansionState } from '../../workspace-card/activity/worktree-card-agents-expansion-state'
import type { WorktreeCardController } from '../../workspace-card/controller/use-worktree-card-controller'
import type { SidebarThread } from '../thread-record'
import { useUnifiedThreads, type CardThreads } from './unified-threads-store'

const NONE: readonly SidebarThread[] = []

/** The rows a card draws under its agents, or null when it has none; always null while the Unified sidebar is off. */
export function useCardThreadRows(card: WorktreeCardController): CardThreads | null {
  const { worktree } = card
  const identity = getWorktreeHostIdentity(worktree)
  const showClosedThreads = useAppStoreKey(
    'settings',
    (settings) => unifiedSidebarView(settings)?.closedThreads === true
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
  const terminals = useUnifiedThreads(
    useShallow((state) => (listed ? (state.terminalsByWorkspace.get(identity) ?? NONE) : NONE))
  )
  const earlier = useUnifiedThreads(
    useShallow((state) => (current ? (state.earlier.get(identity) ?? NONE) : NONE))
  )
  const hasRows = terminals.length > 0 || earlier.length > 0

  const drawsAgents =
    card.showInlineAgentList && !card.compactCards && card.inlineAgentRows.length > 0
  const severalAgents =
    card.inlineAgentRows.filter((row) => row.lineage?.parentPaneKey === undefined).length > 1
  const canFold =
    hasRows &&
    drawsAgents &&
    card.agentActivityDisplayMode === 'compact' &&
    (card.newCardStyleV2 || severalAgents)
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
