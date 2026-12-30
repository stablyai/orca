import {
  collectLayoutLeafIdsInOrder,
  insertLeafBeside
} from '../../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import { focusTerminalTabSurface } from '@/lib/pane-manager/pane-focus/focus-terminal-tab-surface'
import { focusRuntimeTerminalSurface } from '@/runtime/hosted-terminals/mounted-surfaces/mounted-terminal-tab-registry'
import type { RuntimeTerminalPresentation } from '../../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type {
  TerminalLayoutSnapshot,
  TerminalPaneSplitDirection
} from '../../../../../shared/workspace-layout/terminal-tab-types'

export function resolveTerminalPresentation(data: {
  presentation?: RuntimeTerminalPresentation
  activate?: boolean
  focus?: boolean
}): RuntimeTerminalPresentation | undefined {
  if (data.presentation) {
    return data.presentation
  }
  if (data.focus !== undefined) {
    return data.focus ? 'focused' : 'background'
  }
  if (data.activate === true) {
    return 'focused'
  }
  return undefined
}

export function focusTerminalInitiatedTab(
  tabId: string,
  leafId?: string | null,
  worktreeId?: string
): void {
  if (!focusRuntimeTerminalSurface(tabId, leafId, worktreeId)) {
    focusTerminalTabSurface(tabId, leafId)
  }
}

export function addSplitLeafToLayout(
  layout: TerminalLayoutSnapshot | null | undefined,
  sourceLeafId: string,
  newLeafId: string,
  ptyId: string,
  direction: TerminalPaneSplitDirection,
  {
    title,
    activateNewLeaf = true,
    equalize
  }: { title?: string | null; activateNewLeaf?: boolean; equalize?: boolean } = {}
): TerminalLayoutSnapshot {
  const root = layout?.root ?? { type: 'leaf', leafId: sourceLeafId }
  const existingLeafIds = collectLayoutLeafIdsInOrder(root)
  const nextActiveLeafId =
    activateNewLeaf || !layout?.activeLeafId || !existingLeafIds.includes(layout.activeLeafId)
      ? newLeafId
      : layout.activeLeafId
  const nextRoot = existingLeafIds.includes(newLeafId)
    ? root
    : existingLeafIds.includes(sourceLeafId)
      ? insertLeafBeside(
          root,
          sourceLeafId,
          newLeafId,
          direction === 'vertical' ? 'right' : 'bottom',
          equalize ? 'equalize' : 0.5
        )
      : {
          type: 'split' as const,
          direction,
          first: root,
          second: { type: 'leaf' as const, leafId: newLeafId },
          ratio: 0.5
        }
  return {
    ...(layout ?? { root: null, activeLeafId: null, expandedLeafId: null }),
    root: nextRoot,
    activeLeafId: nextActiveLeafId,
    expandedLeafId: null,
    ptyIdsByLeafId: { ...layout?.ptyIdsByLeafId, [newLeafId]: ptyId },
    ...(title ? { titlesByLeafId: { ...layout?.titlesByLeafId, [newLeafId]: title } } : {})
  }
}

export function activateExistingLeafInLayout(
  layout: TerminalLayoutSnapshot | null | undefined,
  leafId: string,
  ptyId: string,
  title?: string | null,
  options: { activateLeaf?: boolean } = {}
): TerminalLayoutSnapshot | null {
  if (!layout?.root || !collectLayoutLeafIdsInOrder(layout.root).includes(leafId)) {
    return null
  }
  const activateLeaf = options.activateLeaf !== false
  return {
    ...layout,
    ...(activateLeaf ? { activeLeafId: leafId, expandedLeafId: null } : {}),
    ptyIdsByLeafId: { ...layout.ptyIdsByLeafId, [leafId]: ptyId },
    ...(title ? { titlesByLeafId: { ...layout.titlesByLeafId, [leafId]: title } } : {})
  }
}
