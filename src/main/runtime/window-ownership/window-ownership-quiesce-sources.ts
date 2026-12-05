// Step 2 of a workspace transfer (§4.3): ask each live source window to hold input for the moving workspaces.

import {
  MAIN_WINDOW_KEY,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import type { WorkspaceOwnerDiff } from '../../../shared/window-ownership/window-owner-resolution'
import type { WindowOwnershipPorts } from './window-ownership-ports'
import type { WindowOwnershipState } from './window-ownership-state'

export async function quiesceAffectedSources(params: {
  readonly state: WindowOwnershipState
  readonly ports: WindowOwnershipPorts
  readonly diff: WorkspaceOwnerDiff
  readonly transferId: string
  readonly quiesceTimeoutMs: number
  readonly skipWindows?: ReadonlySet<string>
}): Promise<{
  readonly heldInputByPty: Map<string, string>
  readonly quiescedWorkspacesBySource: Map<string, WorkspaceIdentity[]>
}> {
  const { state, ports, diff, transferId, quiesceTimeoutMs, skipWindows } = params
  const workspacesBySource = new Map<string, WorkspaceIdentity[]>()
  for (const change of diff.changes) {
    // Only quiesce changes whose target can actually receive them now.
    if (change.toWindowKey !== MAIN_WINDOW_KEY && !ports.windows.isLive(change.toWindowKey)) {
      continue
    }
    if (skipWindows?.has(change.fromWindowKey) || !ports.windows.isLive(change.fromWindowKey)) {
      continue
    }
    const list = workspacesBySource.get(change.fromWindowKey)
    if (list) {
      if (!list.includes(change.workspace)) {
        list.push(change.workspace)
      }
    } else {
      workspacesBySource.set(change.fromWindowKey, [change.workspace])
    }
  }
  const heldInputByPty = new Map<string, string>()
  if (workspacesBySource.size === 0) {
    return { heldInputByPty, quiescedWorkspacesBySource: workspacesBySource }
  }
  await Promise.all(
    [...workspacesBySource.entries()].map(async ([sourceWindowKey, workspaces]) => {
      try {
        const response = await ports.windows.requestRelease(
          sourceWindowKey,
          { transferId, workspaces },
          quiesceTimeoutMs
        )
        if (!response) {
          if (!state.quiesceTimeoutLogged) {
            state.quiesceTimeoutLogged = true
            console.warn(
              `[window-ownership] quiesce release timed out for window "${sourceWindowKey}"; committing anyway`
            )
          }
          return
        }
        const allowedWorkspaces = new Set(workspaces)
        for (const [ptyId, text] of Object.entries(response.heldInput)) {
          if (text.length === 0) {
            continue
          }
          // Only accept held input for PTYs bound to the workspaces requested in this release (R5).
          const ptyWorkspace = state.workspaceByPty.get(ptyId)
          if (!ptyWorkspace || !allowedWorkspaces.has(ptyWorkspace)) {
            continue
          }
          heldInputByPty.set(ptyId, (heldInputByPty.get(ptyId) ?? '') + text)
        }
      } catch {
        // A crashed/disposing source window skips quiesce cleanly.
      }
    })
  )
  return { heldInputByPty, quiescedWorkspacesBySource: workspacesBySource }
}
