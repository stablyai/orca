import type { TerminalLayoutSnapshot } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { removeLayoutLeaf } from '../../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import { normalizeTerminalLayoutSnapshot } from './terminal-layout-normalization'
import { resolveTerminalLayoutActiveLeafId } from './terminal-layout-active-leaf'

export type DetachedTerminalLayoutLeaf = {
  sourceLayout: TerminalLayoutSnapshot
  detachedLayout: TerminalLayoutSnapshot
  ptyId: string | null
}

function omitLeafRecord(
  source: Record<string, string> | undefined,
  leafId: string
): Record<string, string> | undefined {
  if (!source || !Object.hasOwn(source, leafId)) {
    return source
  }
  const next = { ...source }
  delete next[leafId]
  return Object.keys(next).length > 0 ? next : undefined
}

function singleLeafRecord(
  source: Record<string, string> | undefined,
  leafId: string
): Record<string, string> | undefined {
  const value = source?.[leafId]
  return value ? { [leafId]: value } : undefined
}

export function detachTerminalLayoutLeaf(
  snapshot: TerminalLayoutSnapshot | null | undefined,
  leafId: string,
  equalize = false
): DetachedTerminalLayoutLeaf | null {
  const layout = normalizeTerminalLayoutSnapshot(snapshot).snapshot
  const root = removeLayoutLeaf(layout.root, leafId, equalize)
  if (!root || root === layout.root) {
    return null
  }

  const ptyIdsByLeafId = omitLeafRecord(layout.ptyIdsByLeafId, leafId)
  const movedPtyIdsByLeafId = omitLeafRecord(layout.movedPtyIdsByLeafId, leafId)
  const buffersByLeafId = omitLeafRecord(layout.buffersByLeafId, leafId)
  const scrollbackRefsByLeafId = omitLeafRecord(layout.scrollbackRefsByLeafId, leafId)
  const titlesByLeafId = omitLeafRecord(layout.titlesByLeafId, leafId)
  const sourceLayout: TerminalLayoutSnapshot = {
    root,
    activeLeafId: resolveTerminalLayoutActiveLeafId({
      root,
      activeLeafId: layout.activeLeafId === leafId ? null : layout.activeLeafId,
      ptyIdsByLeafId
    }),
    expandedLeafId: layout.expandedLeafId === leafId ? null : layout.expandedLeafId,
    ...(layout.chatLeafId && layout.chatLeafId !== leafId ? { chatLeafId: layout.chatLeafId } : {}),
    ...(ptyIdsByLeafId ? { ptyIdsByLeafId } : {}),
    ...(movedPtyIdsByLeafId ? { movedPtyIdsByLeafId } : {}),
    ...(buffersByLeafId ? { buffersByLeafId } : {}),
    ...(scrollbackRefsByLeafId ? { scrollbackRefsByLeafId } : {}),
    ...(titlesByLeafId ? { titlesByLeafId } : {})
  }

  const detachedPtyIdsByLeafId = singleLeafRecord(layout.ptyIdsByLeafId, leafId)
  const detachedMovedPtyIds = singleLeafRecord(layout.movedPtyIdsByLeafId, leafId)
  const detachedBuffersByLeafId = singleLeafRecord(layout.buffersByLeafId, leafId)
  const detachedScrollbackRefsByLeafId = singleLeafRecord(layout.scrollbackRefsByLeafId, leafId)
  const detachedTitlesByLeafId = singleLeafRecord(layout.titlesByLeafId, leafId)
  return {
    sourceLayout,
    detachedLayout: {
      root: { type: 'leaf', leafId },
      activeLeafId: leafId,
      expandedLeafId: null,
      ...(layout.chatLeafId === leafId ? { chatLeafId: leafId } : {}),
      ...(detachedPtyIdsByLeafId ? { ptyIdsByLeafId: detachedPtyIdsByLeafId } : {}),
      ...(detachedMovedPtyIds ? { movedPtyIdsByLeafId: detachedMovedPtyIds } : {}),
      ...(detachedBuffersByLeafId ? { buffersByLeafId: detachedBuffersByLeafId } : {}),
      ...(detachedScrollbackRefsByLeafId
        ? { scrollbackRefsByLeafId: detachedScrollbackRefsByLeafId }
        : {}),
      ...(detachedTitlesByLeafId ? { titlesByLeafId: detachedTitlesByLeafId } : {})
    },
    ptyId: detachedPtyIdsByLeafId?.[leafId] ?? null
  }
}
