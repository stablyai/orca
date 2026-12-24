import type { ChildProcess } from 'node:child_process'

// Cold starts on Windows under antivirus or post-sleep contention regularly exceed 5 s.
export const WINDOWS_AI_VAULT_SERVICE_READY_TIMEOUT_MS = 15_000
const READY_TIMER_LATE_MS = 1_000

export type AiVaultServiceReadyWaiter = {
  promise: Promise<ChildProcess>
  resolve: (child: ChildProcess) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

export function createAiVaultServiceReadyWaiter(
  timeoutMs: number,
  onTimeout: () => void
): AiVaultServiceReadyWaiter {
  const { promise, resolve, reject } = Promise.withResolvers<ChildProcess>()
  const arm = (): NodeJS.Timeout => {
    const armedAt = performance.now()
    const timer = setTimeout(() => {
      // A timer this late means main was blocked or asleep, so the child's reply may still be unread.
      if (performance.now() - armedAt > timeoutMs + READY_TIMER_LATE_MS) {
        waiter.timer = arm()
        return
      }
      onTimeout()
    }, timeoutMs)
    timer.unref?.()
    return timer
  }
  const waiter: AiVaultServiceReadyWaiter = { promise, resolve, reject, timer: arm() }
  return waiter
}

export function settleAiVaultServiceReadyWaiter(
  waiter: AiVaultServiceReadyWaiter | null,
  outcome: { ok: true; child: ChildProcess } | { ok: false; error: Error }
): boolean {
  if (!waiter) {
    return false
  }
  clearTimeout(waiter.timer)
  if (outcome.ok) {
    waiter.resolve(outcome.child)
  } else {
    waiter.reject(outcome.error)
  }
  return true
}
