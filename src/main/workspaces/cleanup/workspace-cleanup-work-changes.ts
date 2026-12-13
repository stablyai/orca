import type { RuntimeClientEvent } from '../../../shared/remote-runtime/session-graph/runtime-client-events'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { readWorkspaceCleanupWorkTargets } from './workspace-cleanup-work-targets'

const BATCH_SIZE = 100

function takeBatch(pending: Set<string>): string[] {
  const batch: string[] = []
  for (const id of pending) {
    pending.delete(id)
    batch.push(id)
    if (batch.length === BATCH_SIZE) {
      break
    }
  }
  return batch
}

/** Coalesces lifecycle changes without polling, replaying old releases, or scanning on progress. */
export class WorkspaceCleanupWorkChanges {
  private readonly dispatchIds = new Set<string>()
  private readonly itemUids = new Set<string>()
  private readonly worktreeIds = new Set<string>()
  private unsubscribe: (() => void) | null = null
  private draining = false
  private stopped = false

  constructor(
    private readonly deps: {
      runtime: OrcaRuntimeService
      store: RuntimeStore
      enabled: () => boolean
      run: (ids: ReadonlySet<string>) => Promise<unknown>
    }
  ) {}

  start(): void {
    this.unsubscribe = this.deps.runtime
      .getCrewReadModelHost()
      .orchestrationDbChanges.subscribe((change) => {
        if (change.has('topology')) {
          for (const id of change.cleanupDispatchIds ?? change.dispatchIds ?? []) {
            this.dispatchIds.add(id)
          }
          this.wake()
        }
      })
  }

  note(event: RuntimeClientEvent): void {
    if (event.type === 'botsChanged' && event.kinds?.includes('items')) {
      for (const ids of Object.values(event.itemUids ?? {})) {
        for (const id of ids) {
          this.itemUids.add(id)
        }
      }
      this.wake()
    }
  }

  stop(): void {
    this.stopped = true
    this.unsubscribe?.()
    this.unsubscribe = null
    this.clear()
  }

  private clear(): void {
    this.dispatchIds.clear()
    this.itemUids.clear()
    this.worktreeIds.clear()
  }

  private wake(): void {
    if (this.stopped || !this.deps.enabled()) {
      this.clear()
      return
    }
    if (this.draining) {
      return
    }
    this.draining = true
    // Synchronous DB writes have committed (or rolled back) before the first read.
    queueMicrotask(() => {
      void this.drain()
    })
  }

  private async drain(): Promise<void> {
    try {
      while (!this.stopped && this.deps.enabled()) {
        const dispatchIds = takeBatch(this.dispatchIds)
        const itemUids = takeBatch(this.itemUids)
        if (dispatchIds.length > 0 || itemUids.length > 0) {
          const targets = await readWorkspaceCleanupWorkTargets({
            ...this.deps,
            dispatchIds,
            itemUids
          })
          if (targets === null) {
            for (const id of dispatchIds) {
              this.dispatchIds.add(id)
            }
            for (const id of itemUids) {
              this.itemUids.add(id)
            }
            // A still-open transaction waits for the next notice, never a busy retry loop.
            return
          }
          for (const id of targets) {
            this.worktreeIds.add(id)
          }
        }
        if (this.stopped || !this.deps.enabled()) {
          this.clear()
          return
        }
        const ids = takeBatch(this.worktreeIds)
        if (ids.length > 0) {
          await this.deps.run(new Set(ids))
        } else if (this.dispatchIds.size === 0 && this.itemUids.size === 0) {
          return
        }
      }
      this.clear()
    } catch (error) {
      // The periodic pass remains the fallback for unreadable stores or a failed scoped run.
      console.warn('[workspace-cleanup] Checking finished work failed', error)
    } finally {
      this.draining = false
    }
    if (this.dispatchIds.size > 0 || this.itemUids.size > 0 || this.worktreeIds.size > 0) {
      this.wake()
    }
  }
}
