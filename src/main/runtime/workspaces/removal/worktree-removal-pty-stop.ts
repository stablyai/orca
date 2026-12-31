import { verifyLocalTerminalInventory } from './local-terminal-inventory'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import type { RemovalPtyStopOptions } from '../catalog/runtime-worktree-selection'
import { killAllProcessesForWorktree, type WorktreeTeardownRuntime } from './lazy-worktree-teardown'
import { bindCallerStop, type RemovalPtyStop } from './reply-before-caller-stop'

type WorktreeRemovalPtyStopHost = {
  readonly runtime: WorktreeTeardownRuntime
  getLocalProvider(): IPtyProvider | null
  getOnPtyStopped(): ((ptyId: string) => void) | null
}

/** Stops every process of a workspace about to be removed, or refuses when a stop can't be proven. */
export class WorktreeRemovalPtyStop {
  constructor(private readonly host: WorktreeRemovalPtyStopHost) {}

  /** One removal's PTY stop; `beforePtyStop`, then `beforeCallerStop`, run last before the first stop. */
  stopFor(targetId: string, options: RemovalPtyStopOptions): RemovalPtyStop {
    const {
      allowUnverifiedPtyStop = false,
      beforePtyStop,
      afterPtyStop,
      beforeCallerStop
    } = options
    return (worktreeId = targetId, allow = allowUnverifiedPtyStop, accepted) =>
      this.stop(worktreeId, {
        allowUnverifiedStop: allow,
        beforePtyStop,
        afterPtyStop,
        beforeCallerStop: bindCallerStop(beforeCallerStop, accepted)
      })
  }

  async stop(
    worktreeId: string,
    options: {
      connectionId?: string
      allowUnverifiedStop?: boolean
      beforePtyStop?: () => Promise<void>
      afterPtyStop?: () => Promise<void>
      beforeCallerStop?: () => Promise<void>
    } = {}
  ): Promise<void> {
    const { connectionId, allowUnverifiedStop, beforePtyStop, afterPtyStop, beforeCallerStop } =
      options
    if (!connectionId) {
      await verifyLocalTerminalInventory(
        this.host.runtime.parts.ptyHost,
        worktreeId,
        allowUnverifiedStop
      )
    }
    // This process has no SSH PTY provider and cannot stop that host's terminals.
    const provider = connectionId ? null : this.host.getLocalProvider()
    if (!provider) {
      throw new Error(`PTY provider unavailable for worktree deletion: ${worktreeId}`)
    }
    const teardownResult = await killAllProcessesForWorktree(worktreeId, {
      runtime: this.host.runtime,
      // Host-fence path-derived ids so same-id workspaces on other connections survive.
      resolvedWorktreeId: worktreeId,
      localProvider: provider,
      onPtyStopped: this.host.getOnPtyStopped() ?? undefined,
      requirePhysicalStop: true,
      // After the teardown's slow session list, so the veto reads what the teardown would stop.
      beforeStops: async () => {
        await beforePtyStop?.()
        await beforeCallerStop?.() // after the veto, so the caller hears only an accepted removal
      },
      // #11960: only explicit Force Delete bypasses unverified-stop refusal.
      ...(allowUnverifiedStop ? { allowUnverifiedStop: true } : {})
    })
    // Include structured chats in removal totals even when no PTY was stopped.
    const structuredStopped = teardownResult.structuredStopped ?? 0
    const total =
      teardownResult.runtimeStopped +
      teardownResult.providerStopped +
      teardownResult.registryStopped +
      structuredStopped
    if (total > 0) {
      console.info(
        `[worktree-teardown] ${worktreeId} killed runtime=${teardownResult.runtimeStopped} provider=${teardownResult.providerStopped} registry=${teardownResult.registryStopped} structured=${structuredStopped}`
      )
    }
    await afterPtyStop?.()
  }
}
