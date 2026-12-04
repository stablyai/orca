// Which window holds each bound PTY: its workspace's owner, or for a split workspace its tab's group's (§7).

import {
  MAIN_WINDOW_KEY,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import { ownerOfTab, ptyTabResolver } from './window-group-ownership'
import { layoutReaderOf } from './window-ownership-commit'
import type { WindowOwnershipPorts } from './window-ownership-ports'
import type { WindowOwnershipState } from './window-ownership-state'

export function bindWindowPty(
  state: WindowOwnershipState,
  ports: WindowOwnershipPorts,
  ptyId: string,
  ws: WorkspaceIdentity,
  tabId?: string
): void {
  if (!ptyId) {
    return
  }
  if (tabId !== undefined) {
    state.tabByPty.set(ptyId, tabId)
  }
  const previous = state.workspaceByPty.get(ptyId)
  if (previous && previous !== ws) {
    const prevSet = state.ptysByWorkspace.get(previous)
    prevSet?.delete(ptyId)
    if (prevSet && prevSet.size === 0) {
      state.ptysByWorkspace.delete(previous)
    }
  }
  state.workspaceByPty.set(ptyId, ws)
  let set = state.ptysByWorkspace.get(ws)
  if (!set) {
    set = new Set()
    state.ptysByWorkspace.set(ws, set)
  }
  set.add(ptyId)
  // Only a split workspace resolves the tab's group (§7); every other bind is one Map.get.
  const holder = state.appliedGroups.has(ws)
    ? ownerOfTab(
        state,
        layoutReaderOf(ports),
        ws,
        ptyTabResolver(state, state.readWorkspace(ws))(ptyId)
      )
    : (state.applied.get(ws) ?? MAIN_WINDOW_KEY)
  state.holderByPty.set(ptyId, holder)
  ports.ptys.bindPtyToWindow(ptyId, holder)
}

export function unbindWindowPty(
  state: WindowOwnershipState,
  ports: WindowOwnershipPorts,
  ptyId: string
): void {
  const ws = state.workspaceByPty.get(ptyId)
  if (ws !== undefined) {
    state.workspaceByPty.delete(ptyId)
    const set = state.ptysByWorkspace.get(ws)
    set?.delete(ptyId)
    if (set && set.size === 0) {
      state.ptysByWorkspace.delete(ws)
    }
  }
  state.tabByPty.delete(ptyId)
  state.holderByPty.delete(ptyId)
  ports.ptys.clearPtyHolder(ptyId)
}

export function syncWindowPtyHolders(
  state: WindowOwnershipState,
  ports: WindowOwnershipPorts,
  windowKey: string
): void {
  for (const [ws, ptyIds] of state.ptysByWorkspace) {
    const split = state.appliedGroups.has(ws)
    if (!split && (state.applied.get(ws) ?? MAIN_WINDOW_KEY) !== windowKey) {
      continue
    }
    const read = layoutReaderOf(ports)
    const tabOf = split ? ptyTabResolver(state, read(ws)) : undefined
    for (const ptyId of ptyIds) {
      if (!tabOf || ownerOfTab(state, read, ws, tabOf(ptyId)) === windowKey) {
        state.holderByPty.set(ptyId, windowKey)
        ports.ptys.bindPtyToWindow(ptyId, windowKey)
      }
    }
  }
}
