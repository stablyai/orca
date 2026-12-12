// Step 2 of a workspace transfer (§4.3): ask each live source window to hold input for the moving workspaces.

import { randomUUID } from 'node:crypto'
import {
  MAIN_WINDOW_KEY,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import type { WorkspaceOwnerDiff } from '../../../shared/window-ownership/window-owner-resolution'
import type { WindowOwnershipPorts } from './window-ownership-ports'
import type { WindowOwnershipState } from './window-ownership-state'

export type QuiescedTransferRecord = {
  readonly sourceKey: string
  readonly transferId: string
  readonly workspaces: readonly WorkspaceIdentity[]
}

export type QuiesceFailureRecord = {
  readonly sourceKey: string
  readonly reason: 'release_timeout' | 'draft_flush_incomplete'
  readonly workspaces: readonly WorkspaceIdentity[]
}

export async function quiesceAffectedSources(params: {
  readonly state: WindowOwnershipState
  readonly ports: WindowOwnershipPorts
  readonly diff: WorkspaceOwnerDiff
  readonly quiesceTimeoutMs: number
  readonly skipWindows?: ReadonlySet<string>
}): Promise<{
  readonly heldInputByPty: Map<string, string>
  readonly quiescedTransfers: QuiescedTransferRecord[]
  readonly failedSources: QuiesceFailureRecord[]
}> {
  const { state, ports, diff, quiesceTimeoutMs, skipWindows } = params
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
  const quiescedTransfers: QuiescedTransferRecord[] = []
  const failedSources: QuiesceFailureRecord[] = []
  if (workspacesBySource.size === 0) {
    return { heldInputByPty, quiescedTransfers, failedSources }
  }
  await Promise.all(
    [...workspacesBySource.entries()].map(async ([sourceWindowKey, workspaces]) => {
      const transferId = randomUUID()
      quiescedTransfers.push({ sourceKey: sourceWindowKey, transferId, workspaces })
      try {
        const response = await ports.windows.requestRelease(
          sourceWindowKey,
          { transferId, workspaces },
          quiesceTimeoutMs
        )
        if (!response) {
          // A source that died/closed mid-release skips quiesce; a live source that timed out aborts so drafts/keys are kept.
          if (ports.windows.isLive(sourceWindowKey)) {
            if (!state.quiesceTimeoutLogged) {
              state.quiesceTimeoutLogged = true
              console.warn(
                `[window-ownership] quiesce release timed out for window "${sourceWindowKey}"; aborting transfer`
              )
            }
            failedSources.push({
              sourceKey: sourceWindowKey,
              reason: 'release_timeout',
              workspaces
            })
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
        if (response.flushIncomplete && ports.windows.isLive(sourceWindowKey)) {
          failedSources.push({
            sourceKey: sourceWindowKey,
            reason: 'draft_flush_incomplete',
            workspaces
          })
        }
      } catch {
        // A crashed/disposing source window skips quiesce cleanly; a live source that fails aborts.
        if (ports.windows.isLive(sourceWindowKey)) {
          failedSources.push({
            sourceKey: sourceWindowKey,
            reason: 'release_timeout',
            workspaces
          })
        }
      }
    })
  )
  return { heldInputByPty, quiescedTransfers, failedSources }
}
