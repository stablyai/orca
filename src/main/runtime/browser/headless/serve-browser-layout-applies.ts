// Layout commands a headless host's browser tabs send to main, logged rather than thrown.

import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type {
  LayoutApplyOutcome,
  LayoutCommand
} from '../../../../shared/workspace-layout/workspace-layout-command-types'

export type LayoutApply = (
  command: LayoutCommand,
  hostId: WorkspaceSessionPartitionId
) => Promise<LayoutApplyOutcome>

/** True when main applied the command; a refusal or failure is logged, never thrown. */
export function applyLoggedLayoutCommand(
  applyLayout: LayoutApply,
  command: LayoutCommand,
  hostId: WorkspaceSessionPartitionId
): Promise<boolean> {
  return applyLayout(command, hostId).then(
    (outcome) => {
      if (!outcome.ok) {
        console.warn(`[serve-browser-tabs] ${command.type} refused:`, outcome.code)
      }
      return outcome.ok
    },
    (error: unknown) => {
      console.warn(`[serve-browser-tabs] could not ${command.type}:`, error)
      return false
    }
  )
}

/** Applies in flight, so a reply can wait until main's layout holds them all. */
export class PendingLayoutApplies {
  private readonly pending = new Set<Promise<unknown>>()

  track(applying: Promise<unknown>): void {
    const tracked = applying.finally(() => this.pending.delete(tracked))
    this.pending.add(tracked)
  }

  async settled(): Promise<void> {
    while (this.pending.size > 0) {
      await Promise.all(this.pending)
    }
  }
}

/** Resolves once every durable write already queued in `store` has committed. */
export function afterQueuedStoreWrites(
  store: {
    runDurableMutation?: <T>(
      mutate: () => { value: T; persist: false; writtenHostIds: readonly [] }
    ) => Promise<T>
  } | null
): Promise<void> {
  return (
    store
      ?.runDurableMutation?.(() => ({ value: undefined, persist: false, writtenHostIds: [] }))
      .catch(() => {}) ?? Promise.resolve()
  )
}
