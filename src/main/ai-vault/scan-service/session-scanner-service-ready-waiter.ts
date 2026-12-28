import type { ChildProcess } from 'node:child_process'

// Cold starts on Windows under antivirus or post-sleep contention regularly exceed 5 s.
export const WINDOWS_AI_VAULT_SERVICE_READY_TIMEOUT_MS = 15_000
const READY_TIMER_LATE_MS = 1_000
// Search indexing wakes the scanner on its own, often on a busy or just-woken computer.
const UNAWAITED_READY_TIMEOUT_MS = 60_000

export type AiVaultServiceReadyWaiter = {
  promise: Promise<ChildProcess>
  resolve: (child: ChildProcess) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

export function createAiVaultServiceReadyWaiter(
  timeoutMs: number,
  onTimeout: () => void,
  isAwaited: () => boolean = () => true
): AiVaultServiceReadyWaiter {
  const { promise, resolve, reject } = Promise.withResolvers<ChildProcess>()
  const startedAt = performance.now()
  const arm = (): NodeJS.Timeout => {
    const armedAt = performance.now()
    const timer = setTimeout(() => {
      // A timer this late means main was blocked or asleep, so the child's reply may still be unread.
      const now = performance.now()
      if (
        now - armedAt > timeoutMs + READY_TIMER_LATE_MS ||
        (now - startedAt < UNAWAITED_READY_TIMEOUT_MS && !isAwaited())
      ) {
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
