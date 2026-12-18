import type {
  TerminalLayoutSnapshot,
  TerminalTab
} from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { WorkspaceSessionState } from '../../../../../shared/workspace-session/workspace-session-state-types'
import { releaseTerminalLayoutPtyIds } from './terminal-session-row-hydration'
import { normalizeTerminalLayoutSnapshot } from '../../../components/terminal-pane/layout/terminal-layout-normalization'
import {
  pendingStartLeafIdsByTabId,
  resolvePtyBoundActiveLeafId
} from '../../../components/terminal-pane/layout/ownership/terminal-layout-active-leaf'
import type { PaneStartStatus } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { resolveTerminalLayoutPtyOwnershipTransfers } from '../../../../../shared/workspace-layout/terminal-topology/terminal-layout-pty-ownership'
import { sanitizeTerminalLayoutPaneTitles } from '../../../../../shared/workspace-layout/terminal-topology/terminal-pane-title-sanitization'
import type { TerminalLayoutPtyOwnershipTransfer } from './workspace-terminal-hydration-patch'

/** One tab's drawn layout from its saved one, shared by full builds and frame patches: normalized,
 *  focus resolved to a bound pane, then single-pane titles sanitized against the row the focus shows. */
export function drawnTerminalTabLayout(
  layout: TerminalLayoutSnapshot,
  rowFor: (activeLeafId: string | null) => TerminalTab | undefined,
  isLeafPending?: (leafId: string) => boolean
): {
  normalization: ReturnType<typeof normalizeTerminalLayoutSnapshot>
  drawn: TerminalLayoutSnapshot
} {
  const normalization = normalizeTerminalLayoutSnapshot(
    layout,
    isLeafPending ? { isLeafPending } : undefined
  )
  const normalized = normalization.snapshot
  const activeLeafId = normalized.root
    ? resolvePtyBoundActiveLeafId({
        root: normalized.root,
        activeLeafId: normalized.activeLeafId,
        ptyIdsByLeafId: normalized.ptyIdsByLeafId,
        isLeafPending
      })
    : normalized.activeLeafId
  const tab = rowFor(activeLeafId)
  const sanitized = tab ? sanitizeTerminalLayoutPaneTitles(normalized, tab) : normalized
  return { normalization, drawn: { ...sanitized, activeLeafId } }
}

export function buildWorkspaceTerminalLayoutPlan({
  ownershipTransfersByTabId,
  ownershipTransferTabIds,
  publishedLayouts,
  releasedPtyIdsByTabId,
  session,
  tabById,
  validTabIds
}: {
  ownershipTransfersByTabId: Map<string, TerminalLayoutPtyOwnershipTransfer[]>
  ownershipTransferTabIds: ReadonlySet<string> | null
  publishedLayouts?: Readonly<
    Record<
      string,
      {
        tabs: readonly {
          entityId: string
          terminal?: { panes: readonly { leafId: string; status?: PaneStartStatus }[] }
        }[]
      }
    >
  >
  releasedPtyIdsByTabId: ReadonlyMap<string, ReadonlySet<string>>
  session: WorkspaceSessionState
  tabById: ReadonlyMap<string, TerminalTab>
  validTabIds: ReadonlySet<string>
}): Record<string, TerminalLayoutSnapshot> {
  const pendingLeafIdsByTabId = publishedLayouts
    ? pendingStartLeafIdsByTabId(publishedLayouts)
    : undefined
  return Object.fromEntries(
    Object.entries(session.terminalLayoutsByTabId)
      .filter(([tabId]) => validTabIds.has(tabId))
      .map(([tabId, persisted]) => {
        const releasedPtyIds = releasedPtyIdsByTabId.get(tabId)
        const layout = releasedPtyIds
          ? releaseTerminalLayoutPtyIds(persisted, releasedPtyIds)
          : persisted
        const pendingLeafIds = pendingLeafIdsByTabId?.get(tabId)
        const isLeafPending = pendingLeafIds
          ? (leafId: string) => pendingLeafIds.has(leafId)
          : undefined
        const tab = tabById.get(tabId)
        const { normalization, drawn } = drawnTerminalTabLayout(layout, () => tab, isLeafPending)
        if (
          normalization.changed &&
          (!ownershipTransferTabIds || ownershipTransferTabIds.has(tabId))
        ) {
          ownershipTransfersByTabId.set(
            tabId,
            resolveTerminalLayoutPtyOwnershipTransfers(layout, normalization.snapshot)
          )
        }
        return [tabId, drawn]
      })
  )
}
