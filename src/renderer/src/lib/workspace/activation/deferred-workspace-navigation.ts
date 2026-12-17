import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { withWorktreeActivation, type Activation } from './lazy-worktree-activation'

type Cursor = { worktreeId: string; executionHostId: ExecutionHostId | null }
type Step = (activation: Activation) => void
type PendingSteps = { cursor: Cursor; steps: Step[]; signal?: AbortSignal }

let generation = 0
let pending: PendingSteps | undefined
let pendingHistory: { run: Step; signal?: AbortSignal }[] | undefined

export function invalidateWorkspaceNavigation(): void {
  generation++
  pending = undefined
  pendingHistory = undefined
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
  withWorktreeActivation(
    (activation) => {
      if (isCurrent()) {
        run(activation)
      }
    },
    undefined,
    isCurrent
  )
}

export function pendingWorkspaceCursor(): Cursor | undefined {
  return pending?.signal?.aborted ? undefined : pending?.cursor
}

// Pages replay immediately unless an earlier relative command is still waiting on a workspace.
export function navigateHistoryStep(
  run: (activation?: Activation) => 'needs-activation' | void,
  signal?: AbortSignal
): void {
  if (signal?.aborted) {
    return
  }
  if (pendingHistory?.some((step) => !step.signal?.aborted)) {
    pendingHistory.push({ run, signal })
    return
  }
  if (run() !== 'needs-activation') {
    return
  }
  const isCurrent = beginWorkspaceNavigation()
  const steps = [{ run, signal }]
  pendingHistory = steps
  withWorktreeActivation(
    (activation) => {
      if (!isCurrent()) {
        return
      }
      pendingHistory = undefined
      for (const step of steps) {
        if (!step.signal?.aborted) {
          step.run(activation)
        }
      }
    },
    () => {
      if (isCurrent()) {
        pendingHistory = undefined
      }
    },
    () => isCurrent() && steps.some((step) => !step.signal?.aborted)
  )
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
  withWorktreeActivation(
    (activation) => {
      clear()
      if (isCurrent()) {
        for (const apply of batch.steps) {
          apply(activation)
        }
      }
    },
    clear,
    isCurrent
  )
}
