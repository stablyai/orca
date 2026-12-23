import type { PaneStartStatus } from '../../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { TerminalPaneLayoutNode } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import '../terminal-layout-leaf-traversal'
import { collectLayoutLeafIdsInOrder } from '../../../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'

/** Statuses for an unbound pane that is still sleeping or resuming, not failed or exited. */
export function isPendingPaneStartStatus(status: PaneStartStatus | undefined): boolean {
  return status === 'sleeping' || status === 'starting' || status === 'resuming'
}

export function hasPendingPaneStart(
  paneStarts: Readonly<Record<string, { status: PaneStartStatus }>> | undefined,
  tabId: string,
  leafId: string | null | undefined
): boolean {
  return Boolean(leafId && isPendingPaneStartStatus(paneStarts?.[`${tabId}:${leafId}`]?.status))
}

export function pendingStartLeafIdsByTabId(
  layouts: Readonly<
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
): Map<string, Set<string>> | undefined {
  let byTabId: Map<string, Set<string>> | undefined
  for (const layout of Object.values(layouts)) {
    for (const tab of layout.tabs) {
      for (const pane of tab.terminal?.panes ?? []) {
        if (isPendingPaneStartStatus(pane.status)) {
          byTabId ??= new Map()
          let leaves = byTabId.get(tab.entityId)
          if (!leaves) {
            leaves = new Set()
            byTabId.set(tab.entityId, leaves)
          }
          leaves.add(pane.leafId)
        }
      }
    }
  }
  return byTabId
}

function hasLeafPtyBinding(
  ptyIdsByLeafId: Record<string, string> | undefined,
  leafId: string
): boolean {
  return ptyIdsByLeafId ? Object.hasOwn(ptyIdsByLeafId, leafId) : false
}

export function resolveTerminalLayoutActiveLeafId(opts: {
  root: TerminalPaneLayoutNode | null | undefined
  activeLeafId: string | null | undefined
  ptyIdsByLeafId?: Record<string, string>
  isLeafPending?: (leafId: string) => boolean
}): string | null {
  const leafIds = collectLayoutLeafIdsInOrder(opts.root)
  if (leafIds.length === 0) {
    return null
  }

  const leafIdSet = new Set(leafIds)
  const activeLeafId = opts.activeLeafId ?? null
  const hasBoundLeaf = leafIds.some((leafId) => hasLeafPtyBinding(opts.ptyIdsByLeafId, leafId))

  if (
    activeLeafId &&
    leafIdSet.has(activeLeafId) &&
    (!hasBoundLeaf ||
      hasLeafPtyBinding(opts.ptyIdsByLeafId, activeLeafId) ||
      opts.isLeafPending?.(activeLeafId) === true)
  ) {
    return activeLeafId
  }

  if (hasBoundLeaf) {
    return leafIds.find((leafId) => hasLeafPtyBinding(opts.ptyIdsByLeafId, leafId)) ?? null
  }

  return activeLeafId && leafIdSet.has(activeLeafId) ? activeLeafId : leafIds[0]
}

export function resolvePtyBoundActiveLeafId(args: {
  root: TerminalPaneLayoutNode | null | undefined
  activeLeafId: string | null | undefined
  ptyIdsByLeafId: Record<string, string> | null | undefined
  isLeafPending?: (leafId: string) => boolean
}): string | null {
  if (!args.root) {
    return Object.keys(args.ptyIdsByLeafId ?? {})[0] ?? args.activeLeafId ?? null
  }
  return resolveTerminalLayoutActiveLeafId({
    root: args.root,
    activeLeafId: args.activeLeafId,
    ptyIdsByLeafId: args.ptyIdsByLeafId ?? undefined,
    isLeafPending: args.isLeafPending
  })
}
