import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { RuntimePtyController } from '../lifecycle/runtime-pty-controller-contract'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import type { ResolvedWorktree } from '../../workspaces/catalog/runtime-worktree-path-identity'
import type { WorkspaceSessionPartitionId } from '#shared/workspace-session/teammate-homes-session-partition'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import { commitWorkspaceSessionEditOnStore } from './commit-workspace-session-edit'
import {
  getWorktreeExecutionHostId,
  parseExecutionHostId
} from '#shared/execution-host/execution-host'
import type { WorktreePtyHostFence } from '../../workspaces/removal/worktree-pty-host-fence'
import type { WorktreeTerminalStopOptions } from './worktree-terminal-stop-options'
import { collectWorktreePtyIds } from './worktree-pty-collection'
import { teardownRpcDeadline } from '../../workspaces/removal/worktree-teardown-deadline'

/** Workspace lookups that must not outlive the window graph they started under. */
export type ReadyGraphWorkspaces = {
  /** Throws while the graph is loading. */
  captureReadyGraphEpoch(): number
  assertStableReadyGraph(expectedGraphEpoch: number): void
  resolveWorkspaceSelector(selector: string): Promise<ResolvedWorktree>
}

export type WorktreeTerminalStopsHost = {
  getStore(): RuntimeStore | null
  getPtys(): ReadonlyMap<string, RuntimePtyWorktreeRecord>
  getPtyController(): RuntimePtyController | null
  /** Main's bound terminals too, registered or not. */
  boundLeaves(): Iterable<{ worktreeId: string; ptyId: string | null }>
}

/** Durably replaces a host partition's session with `edit`'s result: null skips, an Error refuses. */
export async function commitRuntimeSessionEdit(
  getStore: () => RuntimeStore | null,
  hostId: WorkspaceSessionPartitionId,
  edit: (session: WorkspaceSessionState) => WorkspaceSessionState | Error | null
): Promise<void> {
  await commitWorkspaceSessionEditOnStore(
    () => {
      const store = getStore()
      const read = store?.getWorkspaceSession?.bind(store)
      const snapshots = store?.parts?.sessionSnapshots
      const writeFull = snapshots?.setWorkspaceSession?.bind(snapshots)
      const runDurableMutation = store?.runDurableMutation?.bind(store)
      if (!read || !writeFull || !runDurableMutation) {
        return null
      }
      const writePatch = snapshots?.patchWorkspaceSession?.bind(snapshots)
      return {
        read,
        writeFull,
        ...(writePatch ? { writePatch } : {}),
        runDurableMutation
      }
    },
    hostId,
    edit
  )
}
/** Stops the terminals a worktree has on one host, one list's or every list's. */
export class WorktreeTerminalStops {
  constructor(
    private readonly host: WorktreeTerminalStopsHost,
    private readonly workspaces: ReadyGraphWorkspaces
  ) {}

  private get store(): RuntimeStore | null {
    return this.host.getStore()
  }

  private get ptyController(): RuntimePtyController | null {
    return this.host.getPtyController()
  }

  hostFenceOf(
    worktree: { id: string; repoId?: string } & Parameters<typeof getWorktreeExecutionHostId>[0]
  ): WorktreePtyHostFence {
    const repo = worktree.repoId ? this.store?.getRepo?.(worktree.repoId) : undefined
    const parsedHost = parseExecutionHostId(getWorktreeExecutionHostId(worktree, repo))
    return parsedHost?.kind === 'runtime'
      ? { resolvedRuntimeEnvironmentId: parsedHost.environmentId }
      : { resolvedConnectionId: parsedHost?.kind === 'ssh' ? parsedHost.targetId : null }
  }

  async stop(
    worktreeSelector: string,
    options: WorktreeTerminalStopOptions
  ): Promise<{ stopped: number }> {
    // Why: this mutates live PTYs, so reject while the graph is reloading rather than act on cached leaf ownership.
    const graphEpoch = this.workspaces.captureReadyGraphEpoch()
    const worktree = options.resolvedWorktreeId
      ? { id: options.resolvedWorktreeId }
      : await this.workspaces.resolveWorkspaceSelector(worktreeSelector)
    this.workspaces.assertStableReadyGraph(graphEpoch)
    const pastDeadline = (): boolean =>
      options.deadline !== undefined && Date.now() >= options.deadline
    if (pastDeadline() && !options.requestStopsPastDeadline) {
      return { stopped: 0 }
    }
    // Preserve folder-instance suffixes while normalizing cross-platform path spelling.
    const hostFence =
      options.resolvedWorktreeId ||
      options.resolvedConnectionId !== undefined ||
      options.resolvedRuntimeEnvironmentId !== undefined
        ? options
        : this.hostFenceOf(worktree)
    const ptyIds = collectWorktreePtyIds(
      this.host.boundLeaves(),
      this.host.getPtys(),
      worktree.id,
      hostFence,
      options.list
    )

    let stopped = 0
    for (const ptyId of ptyIds) {
      if (pastDeadline()) {
        if (!options.requestStopsPastDeadline) {
          break
        }
        // Unverified, so never counted: the budget bounds the wait, not who is asked to stop.
        this.requestPtyStopWithoutWaiting(ptyId)
        continue
      }
      const stop = async (): Promise<boolean> => {
        if (pastDeadline()) {
          return false
        }
        try {
          // Why: terminal.stop is a durable receipt; wait for provider exit so
          // onPtyExit de-persists the tab before returning.
          if (this.ptyController?.stopAndWait) {
            // Why: the RPC deadline makes shutdown/list RPCs settle before the sweep deadline.
            if (options.deadline !== undefined) {
              return await this.ptyController.stopAndWait(ptyId, {
                deadlineMs: teardownRpcDeadline(options.deadline)
              })
            }
            return await this.ptyController.stopAndWait(ptyId)
          }
          return Boolean(this.ptyController?.kill(ptyId))
        } catch (error) {
          // A worktree sweep is best-effort per PTY; continue after provider errors.
          console.warn(`[runtime] failed to stop terminal ${ptyId}`, error)
          return false
        }
      }
      const stopResult = options.stopPty
        ? await options.stopPty(ptyId, stop)
        : { stopped: await stop(), owner: true }
      if (stopResult.owner && stopResult.stopped) {
        stopped += 1
      }
    }
    return { stopped }
  }

  private requestPtyStopWithoutWaiting(ptyId: string): void {
    try {
      this.ptyController?.kill(ptyId)
    } catch (error) {
      console.warn(`[runtime] failed to request a stop for terminal ${ptyId}`, error)
    }
  }
}
