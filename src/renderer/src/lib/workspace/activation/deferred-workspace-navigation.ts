import type { workspaceNavigationTarget } from './workspace-navigation-target'
import { withWorktreeActivation, type Activation } from './lazy-worktree-activation'

type Cursor = ReturnType<typeof workspaceNavigationTarget>
type Step = (activation: Activation) => void
type PendingSteps = { steps: { cursor: Cursor; run: Step }[]; signal?: AbortSignal }
type HistoryStep = { run: Step; signal?: AbortSignal; isLive: () => boolean }

let generation = 0
let notified: PromiseWithResolvers<void> | undefined
let pending: PendingSteps | undefined
let pendingHistory: HistoryStep[] | undefined

export function invalidateWorkspaceNavigation(): void {
  generation++
  notified?.resolve()
  notified = undefined
  pending = undefined
  pendingHistory = undefined
}

export function cancelSidebarSteps(): void {
  if (pending && !pending.signal) {
    invalidateWorkspaceNavigation()
  }
}

export function captureWorkspaceNavigation(owner?: AbortSignal | (() => boolean)): () => boolean {
  const scheduled = generation
  return () => scheduled === generation && (typeof owner === 'function' ? owner() : !owner?.aborted)
}

export function beginWorkspaceNavigation(owner?: AbortSignal | (() => boolean)): () => boolean {
  invalidateWorkspaceNavigation()
  return captureWorkspaceNavigation(owner)
}

// A notified switch also waits for catalog discovery. Supersession releases its waiters immediately.
export function beginNotifiedNavigation(owner: () => boolean) {
  const current = beginWorkspaceNavigation(owner)
  const request = Promise.withResolvers<void>()
  notified = request
  return {
    isCurrent: () => notified === request && current(),
    settled: request.promise,
    settle: () => {
      if (notified === request) {
        notified = undefined
        request.resolve()
      }
    }
  }
}

export function pendingNotifiedNavigation(): Promise<void> | undefined {
  return notified?.promise
}

export function runWorkspaceFallback(isCurrent: () => boolean, run: () => void): void {
  const apply = () => {
    if (isCurrent()) {
      run()
    }
  }
  const navigation = pendingNotifiedNavigation()
  if (navigation) {
    void navigation.then(apply)
  } else {
    apply()
  }
}

export function navigateWithActivation(
  run: Step,
  owner: AbortSignal | (() => boolean) | undefined
): void {
  withWorktreeActivation(run, beginWorkspaceNavigation(owner))
}

export function pendingWorkspaceCursor(): Cursor | undefined {
  return pending?.signal?.aborted ? undefined : pending?.steps.at(-1)?.cursor
}

// Pages replay immediately unless an earlier relative command is still waiting on a workspace.
export function navigateHistoryStep(
  run: (activation?: Activation) => 'needs-activation' | void,
  signal?: AbortSignal,
  isLive: () => boolean = () => true
): void {
  if (signal?.aborted) {
    return
  }
  if (pendingHistory?.some((step) => !step.signal?.aborted)) {
    pendingHistory.push({ run, signal, isLive })
    return
  }
  if (run() !== 'needs-activation') {
    return
  }
  const isCurrent = beginWorkspaceNavigation()
  const steps = [{ run, signal, isLive }]
  pendingHistory = steps
  withWorktreeActivation(
    (activation) => {
      for (const step of steps) {
        if (!step.signal?.aborted) {
          step.run(activation)
        }
      }
    },
    () => isCurrent() && steps.some((step) => !step.signal?.aborted && step.isLive()),
    () => {
      if (pendingHistory === steps) {
        pendingHistory = undefined
      }
    }
  )
}

// Separate presses advance from the pending host-qualified row. Commit the batch in order.
export function queueWorkspaceStep(cursor: Cursor, run: Step, signal?: AbortSignal): void {
  if (pending && !pending.signal?.aborted && pending.signal === signal) {
    pending.steps.push({ cursor, run })
    return
  }
  const isCurrent = beginWorkspaceNavigation(signal)
  const batch = { steps: [{ cursor, run }], signal }
  pending = batch
  const clear = (): void => {
    if (pending === batch) {
      pending = undefined
    }
  }
  withWorktreeActivation(
    (activation) => {
      for (const step of batch.steps) {
        if (!signal?.aborted && step.cursor.isLive()) {
          step.run(activation)
        }
      }
    },
    () => isCurrent() && batch.steps.some((step) => step.cursor.isLive()),
    clear
  )
}
