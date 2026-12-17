import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { withWorktreeActivation, type Activation } from './lazy-worktree-activation'

type Cursor = { worktreeId: string; executionHostId: ExecutionHostId | null }
type Step = (activation: Activation) => void
type PendingSteps = { cursor: Cursor; steps: Step[]; signal?: AbortSignal }

let generation = 0
let pending: PendingSteps | undefined

export function invalidateWorkspaceNavigation(): void {
  generation++
  pending = undefined
}

export function cancelSidebarSteps(): void {
  if (pending && !pending.signal) {
    invalidateWorkspaceNavigation()
  }
}

export function beginWorkspaceNavigation(signal?: AbortSignal): () => boolean {
  invalidateWorkspaceNavigation()
  const scheduled = generation
  return () => scheduled === generation && !signal?.aborted
}

export function navigateWithActivation(run: Step, signal?: AbortSignal): void {
  const isCurrent = beginWorkspaceNavigation(signal)
  withWorktreeActivation((activation) => {
    if (isCurrent()) {
      run(activation)
    }
  })
}

export function pendingWorkspaceCursor(): Cursor | undefined {
  return pending?.signal?.aborted ? undefined : pending?.cursor
}

// Separate presses advance from the pending host-qualified row. Commit the batch in order.
export function queueWorkspaceStep(cursor: Cursor, step: Step, signal?: AbortSignal): void {
  if (pending && !pending.signal?.aborted && pending.signal === signal) {
    pending.cursor = cursor
    pending.steps.push(step)
    return
  }
  const isCurrent = beginWorkspaceNavigation(signal)
  const batch = { cursor, steps: [step], signal }
  pending = batch
  const clear = (): void => {
    if (pending === batch) {
      pending = undefined
    }
  }
  withWorktreeActivation((activation) => {
    clear()
    if (isCurrent()) {
      for (const apply of batch.steps) {
        apply(activation)
      }
    }
  }, clear)
}
