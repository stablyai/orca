import {
  MAIN_WINDOW_KEY,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import type { WindowOwnershipPorts } from './window-ownership-ports'
import type { WindowOwnershipState } from './window-ownership-state'

export function bindWindowPty(
  state: WindowOwnershipState,
  ports: WindowOwnershipPorts,
  ptyId: string,
  ws: WorkspaceIdentity
): void {
  if (!ptyId) {
    return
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
  ports.ptys.bindPtyToWindow(ptyId, state.applied.get(ws) ?? MAIN_WINDOW_KEY)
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
  ports.ptys.clearPtyHolder(ptyId)
}
