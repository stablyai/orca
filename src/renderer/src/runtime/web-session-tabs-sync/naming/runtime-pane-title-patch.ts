import {
  collectRuntimePaneLeafIds,
  isRuntimePaneTitleOrphan,
  liveSlotIdsAreDense,
  resolveRuntimePaneTitleLeafId,
  resolveRuntimePaneTitleLeafIdFromSparseSlots
} from '#shared/workspace-layout/terminal-topology/runtime-pane-title-leaf-id'
import { FIRST_PANE_ID } from '#shared/workspace-layout/pane-key'
import { isTerminalLeafId, makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { normalizeCompatibleAgentTitleForOwner } from '#shared/agent-status/title/agent-title-owner'
import { resolvePaneAgentOwnerRecord } from '#shared/agent-status/identity/pane-agent-owner'
import { findRegisteredTerminalTab } from '../../hosted-terminals/mounted-surfaces/mounted-terminal-tab-registry'
import { clientAgentStatusFencesHost } from '../agent-status/agent-status-primitives'
import {
  presentationRecordDraft,
  finishPresentationRecord
} from '../snapshots/presentation-record-drafts'
import type {
  MirroredTerminalTab,
  WebSessionTabsBatchContext,
  WebSessionTabsSyncState
} from '../state'
import type { RuntimeMobileSessionTerminalClientTab } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'

type HostSurface = RuntimeMobileSessionTerminalClientTab

/** A pruned leaf's surface is also found under the local leaf that kept its pane. */
function hostSurfacesOfTab(
  hostSurfaces: ReadonlyMap<string, HostSurface> | undefined,
  retainedSurfaceByPrunedLeafId: MirroredTerminalTab['retainedSurfaceByPrunedLeafId']
): ReadonlyMap<string, HostSurface> {
  const byLeaf = new Map(hostSurfaces)
  for (const [hostLeafId, retainedSurface] of retainedSurfaceByPrunedLeafId ?? []) {
    const surface = byLeaf.get(hostLeafId)
    if (surface) {
      byLeaf.set(retainedSurface.leafId, surface)
    }
  }
  return byLeaf
}

/** The title the host gives a pane now. Null where its surface must not replace the saved one. */
function paneTitleFromHost(
  state: WebSessionTabsSyncState,
  tab: MirroredTerminalTab['tab'],
  leafId: string,
  surface: HostSurface,
  now: number
): string | null {
  // A pending handle's placeholder carries no new title evidence.
  if (
    !surface.title.trim() ||
    (surface.status === 'pending-handle' && surface.title === 'Terminal')
  ) {
    return null
  }
  const paneKey = makePaneKey(tab.id, leafId)
  // Keep the existing byte-stream ownership fence while that writer is fresh.
  if (
    clientAgentStatusFencesHost(
      paneKey,
      state.agentStatusByPaneKey.get(paneKey),
      surface.agentStatus,
      now
    )
  ) {
    return null
  }
  const owner = resolvePaneAgentOwnerRecord({
    launchAgent: surface.launchAgent ?? tab.launchAgent,
    hookAgent: surface.agentStatus?.agentType
  })
  return normalizeCompatibleAgentTitleForOwner(surface.title, owner?.agent, {
    ownerIsLaunch: owner?.ownerIsLaunch === true
  })
}

/** Reconcile saved pane titles with the accepted host inventory, including inactive tabs. */
export function buildMirroredRuntimePaneTitlePatch(
  state: WebSessionTabsSyncState,
  tabs: readonly MirroredTerminalTab[],
  surfaces: readonly HostSurface[],
  now: number,
  batchContext?: WebSessionTabsBatchContext
): Partial<WebSessionTabsSyncState> | null {
  const titles = state.runtimePaneTitlesByTabId
  if (!titles) {
    return null
  }
  const titledTabs = tabs.flatMap((entry) => {
    const paneTitles = titles[entry.tab.id]
    return paneTitles ? [{ ...entry, paneTitles }] : []
  })
  if (titledTabs.length === 0) {
    return null
  }
  const surfacesByTab = new Map<string, Map<string, HostSurface>>()
  for (const surface of surfaces) {
    const byLeaf = surfacesByTab.get(surface.parentTabId) ?? new Map<string, HostSurface>()
    byLeaf.set(surface.leafId, surface)
    surfacesByTab.set(surface.parentTabId, byLeaf)
  }
  const draft = presentationRecordDraft(state, 'runtimePaneTitlesByTabId', batchContext)
  for (const { tab, hostTabId, layout, retainedSurfaceByPrunedLeafId, paneTitles } of titledTabs) {
    const leaves = new Set(collectRuntimePaneLeafIds(layout.root))
    const liveSlotIds = Object.keys(paneTitles)
      .map(Number)
      .filter((id) => Number.isInteger(id) && id >= FIRST_PANE_ID)
      .sort((a, b) => a - b)
    const liveSlotsAreDense = liveSlotIdsAreDense(liveSlotIds, leaves.size)
    const manager = findRegisteredTerminalTab(tab.id, tab.worktreeId)?.tab.getManager()
    const hostSurfaces = hostSurfacesOfTab(
      surfacesByTab.get(hostTabId),
      retainedSurfaceByPrunedLeafId
    )
    let nextPaneTitles: Record<string, string> = paneTitles
    for (const [runtimePaneId, title] of Object.entries(paneTitles)) {
      const leafId = isTerminalLeafId(runtimePaneId)
        ? runtimePaneId
        : manager
          ? manager.getLeafId(Number(runtimePaneId))
          : (resolveRuntimePaneTitleLeafIdFromSparseSlots({
              layout: state.terminalLayoutsByTabId[tab.id],
              paneId: Number(runtimePaneId),
              liveSlotIds,
              ptyIds: state.ptyIdsByTabId[tab.id] ?? []
            }) ?? (liveSlotsAreDense ? resolveRuntimePaneTitleLeafId(layout, runtimePaneId) : null))
      // Why: a slot the layout cannot place is not proof the pane was removed.
      if (leafId === null) {
        continue
      }
      const surface = leaves.has(leafId) ? hostSurfaces.get(leafId) : undefined
      if (surface) {
        const nextTitle = paneTitleFromHost(state, tab, leafId, surface, now)
        if (nextTitle !== null && nextTitle !== title) {
          if (nextPaneTitles === paneTitles) {
            nextPaneTitles = { ...paneTitles }
          }
          // Runtime slots remain numeric until the pane manager migrates; refresh their values in place.
          nextPaneTitles[runtimePaneId] = nextTitle
        }
      } else if (
        // Only a durable leaf absent from both the host layout and local panes proves removal.
        isRuntimePaneTitleOrphan(runtimePaneId, leaves) &&
        manager?.getNumericIdForLeaf(runtimePaneId) == null
      ) {
        if (nextPaneTitles === paneTitles) {
          nextPaneTitles = { ...paneTitles }
        }
        delete nextPaneTitles[runtimePaneId]
      }
    }
    if (nextPaneTitles !== paneTitles) {
      draft.set(tab.id, nextPaneTitles)
    }
  }
  const nextTitles = finishPresentationRecord(
    state,
    'runtimePaneTitlesByTabId',
    draft,
    batchContext
  )
  return nextTitles === titles ? null : { runtimePaneTitlesByTabId: nextTitles }
}
