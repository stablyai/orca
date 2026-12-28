import { AsyncLocalStorage } from 'node:async_hooks'
import type { WorkspaceLifecycleKind } from '../../../../shared/sidebar-list/feed-facts/workspace-lifecycle-hints'

export const WORKSPACE_DELETED_ERROR = 'workspace_deleted'

/** `unverifiable`: the execution host never confirmed the outcome, so the queue pauses. */
export type LifecycleOutcome = 'settled' | 'unverifiable' | 'recovered'

/** Equal non-null keys join; null never coalesces (e.g. per-caller early-reply callbacks). */
export type LifecycleDeleteOptions = {
  key: string | null
  /** Force Delete/--force explicitly bypasses a paused queue. */
  force: boolean
  label: string
}

export type LifecycleCommand<T> = {
  kind: Exclude<WorkspaceLifecycleKind, 'create'>
  run: () => Promise<T>
  outcome?: (result: T) => LifecycleOutcome
  /** Whether a thrown error means contact was lost mid-run rather than a definite failure. */
  lostContact?: (error: unknown) => boolean
  observe?: () => Promise<void>
  /** Workspace sleep can recover only a sleep of the same terminal and chat hosts. */
  sleepScope?: string
  /** The VM owning this sleep when it was requested, before a recovery can overtake the queue. */
  sleepVmId?: string
  /** Permission to run during that pause. Only a recovered outcome can retire it. */
  bypassPause?: boolean
  delete?: LifecycleDeleteOptions
}

export type LifecycleMembership = (done: () => void) => void

export type LifecycleAttempt = {
  outcome: LifecycleOutcome
  value?: unknown
  error?: unknown
  threw: boolean
}

export async function attemptLifecycleCommand(
  command: LifecycleCommand<unknown>
): Promise<LifecycleAttempt> {
  try {
    const value = await command.run()
    return { outcome: command.outcome?.(value) ?? 'settled', value, threw: false }
  } catch (error) {
    return {
      outcome: command.lostContact?.(error) ? 'unverifiable' : 'settled',
      error,
      threw: true
    }
  }
}

/** Runs in its submitter's async context, not the queue drainer's: its writes count for its own request. */
export function boundToSubmitter<T>(command: LifecycleCommand<T>): LifecycleCommand<T> {
  // Run queued workspace lifecycle commands in order.
  const inContext = AsyncLocalStorage.snapshot()
  return { ...command, run: () => inContext(command.run) }
}
