// Main places live local terminals absent from every pane at startup/window load, reusing their free recorded pane or creating a tab.

import { randomUUID } from 'node:crypto'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/workspace/identity/floating-workspace-id'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type {
  CommandOf,
  LayoutApplyReply
} from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { errorMessage } from '../../../../shared/errors/error-message'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import type { UnknownWorkspaceTerminal } from '../../workspaces/removal/unknown-workspace-terminals'
import type { PtyPaneOf, PtyPaneSource } from '../surface/pty-pane-query'

type PlacementPty = PtyPaneSource &
  Pick<
    RuntimePtyWorktreeRecord,
    | 'incarnationId'
    | 'worktreeId'
    | 'worktreeInferredFromCwd'
    | 'connectionId'
    | 'runtimeSessionOwned'
    | 'connected'
    | 'adoptedRootProcess'
  >

export type LiveTerminalPlacementPorts = {
  /** A fresh census of every local workspace; null when the host could not answer. */
  refreshInventory: () => Promise<{
    exitingPtyIds?: ReadonlySet<string>
    /** The workspaces this host knows: a terminal filed under any other id has no tab to join. */
    workspaceIds: ReadonlySet<string>
  } | null>
  ptys: () => Iterable<PlacementPty>
  /** A spawn still binding its pane (its workspace's spawn lock is held), or a close still stopping it: not proven to have none. */
  isStillBinding: (pty: PlacementPty) => boolean
  paneOf: PtyPaneOf
  hostIds: () => readonly ExecutionHostId[]
  session: (hostId: ExecutionHostId) => WorkspaceSessionState | null | undefined
  apply: (command: CommandOf<'createTerminalTab'> & { tabId: string }) => Promise<LayoutApplyReply>
  /** Records the pane main showed the terminal in, so a census names it as the terminal's pane. */
  recordPane: (ptyId: string, paneKey: string) => void
}

export type LiveTerminalPlacement = {
  placed: string[]
  declined: string[]
  unknownWorkspace: UnknownWorkspaceTerminal[]
}

function paneBoundPtyIds(ports: LiveTerminalPlacementPorts): Set<string> {
  const bound = new Set<string>()
  for (const hostId of ports.hostIds()) {
    const session = ports.session(hostId)
    for (const layout of Object.values(session?.terminalLayoutsByTabId ?? {})) {
      for (const ptyId of Object.values(layout.ptyIdsByLeafId ?? {})) {
        if (ptyId) {
          bound.add(ptyId)
        }
      }
    }
    for (const tabs of Object.values(session?.tabsByWorktree ?? {})) {
      for (const tab of tabs) {
        if (tab.ptyId) {
          bound.add(tab.ptyId)
        }
      }
    }
  }
  return bound
}

function recordedPaneKeyOf(
  ports: LiveTerminalPlacementPorts,
  pty: PlacementPty
): string | undefined {
  const { tabId, paneKey } = ports.paneOf(pty)
  const pane = parsePaneKey(paneKey ?? '')
  return pane && pane.tabId === tabId && paneKey ? paneKey : undefined
}

/** Fast O(1) eligibility check before scanning all partitions for pane-bound PTY ids. */
function isPlacementCandidate(
  pty: PlacementPty,
  inventory: { exitingPtyIds?: ReadonlySet<string> }
): boolean {
  return (
    pty.connected &&
    pty.connectionId === null &&
    !pty.runtimeSessionOwned &&
    pty.worktreeId !== FLOATING_TERMINAL_WORKTREE_ID &&
    !inventory.exitingPtyIds?.has(pty.ptyId)
  )
}

/** Failed census places nothing; individual placement failures must not block other terminals or startup. */
export async function placeUnshownLiveTerminals(
  ports: LiveTerminalPlacementPorts
): Promise<LiveTerminalPlacement> {
  const placement: LiveTerminalPlacement = { placed: [], declined: [], unknownWorkspace: [] }
  const failures: string[] = []
  const inventory = await ports.refreshInventory().catch((error: unknown) => {
    failures.push(`census: ${errorMessage(error)}`)
    return null
  })
  // An unanswered census proves nothing unshown.
  if (inventory) {
    // Reuse bound-PTY snapshot only within a synchronous run; cleared before any await so it cannot go stale.
    let bound: Set<string> | null = null
    // Snapshot and order deterministically: reclaim recorded panes before appending unrecorded ones.
    const candidates = Array.from(ports.ptys())
      .map((pty) => ({ pty, hasRecordedPane: recordedPaneKeyOf(ports, pty) !== undefined }))
      .toSorted((a, b) => {
        if (a.hasRecordedPane !== b.hasRecordedPane) {
          return a.hasRecordedPane ? -1 : 1
        }
        return a.pty.ptyId < b.pty.ptyId ? -1 : a.pty.ptyId > b.pty.ptyId ? 1 : 0
      })
    for (const { pty } of candidates) {
      try {
        if (!isPlacementCandidate(pty, inventory) || ports.isStillBinding(pty)) {
          continue
        }
        if (!inventory.workspaceIds.has(pty.worktreeId)) {
          if (!pty.worktreeInferredFromCwd) {
            placement.unknownWorkspace.push({
              ptyId: pty.ptyId,
              worktreeId: pty.worktreeId,
              incarnationId: pty.incarnationId ?? undefined,
              rootPid: pty.adoptedRootProcess?.pid
            })
          }
          continue
        }
        bound ??= paneBoundPtyIds(ports)
        if (bound.has(pty.ptyId)) {
          continue
        }
        const recordedPaneKey = recordedPaneKeyOf(ports, pty)
        bound = null
        await applyPlacement(ports, pty, recordedPaneKey, placement)
      } catch (error) {
        placement.declined.push(pty.ptyId)
        failures.push(`${pty.ptyId}: ${errorMessage(error)}`)
      }
    }
  }
  if (placement.declined.length > 0 || failures.length > 0) {
    console.warn('[layout] live terminals left without a pane', placement.declined, failures)
  }
  return placement
}

async function applyPlacement(
  ports: LiveTerminalPlacementPorts,
  pty: PlacementPty,
  recordedPaneKey: string | undefined,
  placement: LiveTerminalPlacement
): Promise<void> {
  const reply = await ports.apply({
    type: 'createTerminalTab',
    workspace: pty.worktreeId,
    tabId: randomUUID(),
    leafId: randomUUID(),
    adopt: {
      ptyId: pty.ptyId,
      ...(pty.incarnationId ? { incarnationId: pty.incarnationId } : {}),
      ...(recordedPaneKey ? { recordedPaneKey } : {})
    }
  })
  if (reply.ok) {
    // Binding completes placement; recording the pane is only a census convenience.
    placement.placed.push(pty.ptyId)
    if (reply.result.paneKey) {
      try {
        ports.recordPane(pty.ptyId, reply.result.paneKey)
      } catch (error) {
        console.warn('[layout] placed terminal kept its old pane record:', errorMessage(error))
      }
    }
  } else if (reply.code !== 'host_not_owned') {
    placement.declined.push(pty.ptyId)
  }
}

/** Placement failures must never block startup or client attachment. */
export async function placeUnshownLiveTerminalsBestEffort(
  queries: { placeUnshownLiveTerminals: () => Promise<unknown> } | undefined
): Promise<void> {
  try {
    await queries?.placeUnshownLiveTerminals()
  } catch (error) {
    console.warn('[layout] showing live terminals failed:', errorMessage(error))
  }
}

export function exitingPtyIdsOf(sessions: readonly { id: string; exiting?: true }[]): Set<string> {
  return new Set(sessions.flatMap((session) => (session.exiting === true ? [session.id] : [])))
}
