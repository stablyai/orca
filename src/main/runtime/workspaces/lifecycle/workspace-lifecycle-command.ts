import type { WorkspaceLifecycleKind } from '../../../../shared/sidebar-list/feed-facts/workspace-lifecycle-hints'

export const WORKSPACE_DELETED_ERROR = 'workspace_deleted'

/** `unverifiable`: the execution host never confirmed the outcome, so the queue pauses. */
export type LifecycleOutcome = 'settled' | 'unverifiable'

/** Equal pending deletes join; different options, targets or wait modes are refused. */
export type LifecycleDeleteOptions = {
  key: string
  /** Force Delete/--force explicitly bypasses a paused queue. */
  force: boolean
  label: string
  /** `worktreeIdDeleteSubject(id)` when the route knows the exact id, else the raw selector. Never folded:
   *  only an identical subject shares a reply. */
  subject: string
  /** Whether this caller's reply means "removal finished" (true) or "removal accepted" (false). */
  waits: boolean
}

/** Every route that knows the exact workspace id uses the `id:` wire spelling, so they share one subject. */
export function worktreeIdDeleteSubject(worktreeId: string): string {
  return `id:${worktreeId}`
}

export type LifecycleCommand<T> = {
  kind: Exclude<WorkspaceLifecycleKind, 'create'>
  run: () => Promise<T>
  outcome?: (result: T) => LifecycleOutcome
  /** Whether a thrown error means contact was lost mid-run rather than a definite failure. */
  lostContact?: (error: unknown) => boolean
  observe?: () => Promise<void>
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
