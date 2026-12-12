import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { layoutContainsLeafId } from '../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'

/** Keep parked scrollback records/refs intact across intervening saves until delivered to the showing window. */
export function preservePendingParkedScrollback(
  session: WorkspaceSessionState,
  prior: WorkspaceSessionState | undefined,
  pendingRefs: Map<string, string | null>
): WorkspaceSessionState {
  if (!prior || pendingRefs.size === 0) {
    return session
  }
  let nextLayouts = session.terminalLayoutsByTabId
  let nextLocalOnly = session.localOnlyScrollbackByTabId
  for (const paneKey of pendingRefs.keys()) {
    const parsed = parsePaneKey(paneKey)
    if (!parsed) {
      pendingRefs.delete(paneKey)
      continue
    }
    const { tabId, leafId } = parsed
    const layout = nextLayouts?.[tabId]
    if (!layout || (layout.root && !layoutContainsLeafId(layout.root, leafId))) {
      // Closed tab/pane releases its delivery hold so its retired snapshot file can be cleaned up.
      pendingRefs.delete(paneKey)
      continue
    }
    const priorLocal = prior.localOnlyScrollbackByTabId?.[tabId]?.[leafId]
    if (priorLocal !== undefined && nextLocalOnly?.[tabId]?.[leafId] === undefined) {
      const mergedLocalOnly =
        nextLocalOnly === session.localOnlyScrollbackByTabId
          ? { ...session.localOnlyScrollbackByTabId }
          : (nextLocalOnly ?? {})
      mergedLocalOnly[tabId] = { ...mergedLocalOnly[tabId], [leafId]: priorLocal }
      nextLocalOnly = mergedLocalOnly
    }
    const priorLayout = prior.terminalLayoutsByTabId?.[tabId]
    const priorBuf = priorLayout?.buffersByLeafId?.[leafId]
    const priorRef = priorLayout?.scrollbackRefsByLeafId?.[leafId]
    const needsBuf = priorBuf !== undefined && layout.buffersByLeafId?.[leafId] === undefined
    const needsRef = priorRef !== undefined && layout.scrollbackRefsByLeafId?.[leafId] === undefined
    if (needsBuf || needsRef) {
      if (nextLayouts === session.terminalLayoutsByTabId) {
        nextLayouts = { ...session.terminalLayoutsByTabId }
      }
      nextLayouts[tabId] = {
        ...layout,
        ...(needsBuf ? { buffersByLeafId: { ...layout.buffersByLeafId, [leafId]: priorBuf } } : {}),
        ...(needsRef
          ? { scrollbackRefsByLeafId: { ...layout.scrollbackRefsByLeafId, [leafId]: priorRef } }
          : {})
      }
    }
  }
  if (
    nextLayouts === session.terminalLayoutsByTabId &&
    nextLocalOnly === session.localOnlyScrollbackByTabId
  ) {
    return session
  }
  return {
    ...session,
    terminalLayoutsByTabId: nextLayouts,
    ...(nextLocalOnly !== undefined ? { localOnlyScrollbackByTabId: nextLocalOnly } : {})
  }
}

/** Strip a single delivered leaf's parked scrollback without touching dormant siblings. */
export function stripDeliveredParkedScrollbackForLeaf(
  session: WorkspaceSessionState,
  tabId: string,
  leafId: string
): WorkspaceSessionState {
  let nextLocalOnly = session.localOnlyScrollbackByTabId
  const tabLocalOnly = session.localOnlyScrollbackByTabId?.[tabId]
  if (tabLocalOnly && Object.hasOwn(tabLocalOnly, leafId)) {
    const { [leafId]: _removed, ...keptLeaves } = tabLocalOnly
    const updated = { ...session.localOnlyScrollbackByTabId }
    if (Object.keys(keptLeaves).length > 0) {
      updated[tabId] = keptLeaves
    } else {
      delete updated[tabId]
    }
    nextLocalOnly = updated
  }
  let nextLayouts = session.terminalLayoutsByTabId
  const layout = session.terminalLayoutsByTabId?.[tabId]
  if (layout) {
    const hasBuf = Boolean(layout.buffersByLeafId && Object.hasOwn(layout.buffersByLeafId, leafId))
    const hasRef = Boolean(
      layout.scrollbackRefsByLeafId && Object.hasOwn(layout.scrollbackRefsByLeafId, leafId)
    )
    if (hasBuf || hasRef) {
      const nextLayout = { ...layout }
      if (hasBuf && layout.buffersByLeafId) {
        const { [leafId]: _removedBuf, ...keptBuffers } = layout.buffersByLeafId
        if (Object.keys(keptBuffers).length > 0) {
          nextLayout.buffersByLeafId = keptBuffers
        } else {
          delete nextLayout.buffersByLeafId
        }
      }
      if (hasRef && layout.scrollbackRefsByLeafId) {
        const { [leafId]: _removedRef, ...keptRefs } = layout.scrollbackRefsByLeafId
        if (Object.keys(keptRefs).length > 0) {
          nextLayout.scrollbackRefsByLeafId = keptRefs
        } else {
          delete nextLayout.scrollbackRefsByLeafId
        }
      }
      nextLayouts = { ...session.terminalLayoutsByTabId, [tabId]: nextLayout }
    }
  }
  if (
    nextLocalOnly === session.localOnlyScrollbackByTabId &&
    nextLayouts === session.terminalLayoutsByTabId
  ) {
    return session
  }
  return {
    ...session,
    terminalLayoutsByTabId: nextLayouts,
    ...(nextLocalOnly !== undefined ? { localOnlyScrollbackByTabId: nextLocalOnly } : {})
  }
}
