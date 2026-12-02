import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'

const INTERRUPT_CONFIRMATION_TIMEOUT_MS = 10_000

export class TerminalInterruptConfirmations {
  private readonly checks = new WeakMap<RuntimePtyWorktreeRecord, Set<() => void>>()

  onIdle(pty: RuntimePtyWorktreeRecord): void {
    this.checks.get(pty)?.forEach((check) => check())
  }

  wait(
    pty: RuntimePtyWorktreeRecord,
    signal: AbortSignal,
    read: () => boolean | undefined,
    subscribeToHook: (check: () => void) => () => void
  ): Promise<boolean> {
    return confirmTerminalInterrupt({
      signal,
      read,
      subscribe: (check) => {
        const checks = this.checks.get(pty) ?? new Set()
        checks.add(check)
        this.checks.set(pty, checks)
        const unsubscribe = subscribeToHook(check)
        return () => {
          checks.delete(check)
          unsubscribe()
        }
      }
    })
  }
}

function confirmTerminalInterrupt(options: {
  signal: AbortSignal
  subscribe: (check: () => void) => () => void
  read: () => boolean | undefined
}): Promise<boolean> {
  const { signal, subscribe, read } = options
  if (signal.aborted) {
    return Promise.resolve(false)
  }
  return new Promise<boolean>((resolve) => {
    const check = () => {
      try {
        return read()
      } catch {
        return false
      }
    }
    const finish = (confirmed: boolean) => {
      unsubscribe()
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      resolve(confirmed)
    }
    const abort = () => finish(false)
    const unsubscribe = subscribe(() => {
      const confirmed = check()
      if (confirmed !== undefined) {
        finish(confirmed)
      }
    })
    const timer = setTimeout(() => finish(check() === true), INTERRUPT_CONFIRMATION_TIMEOUT_MS)
    signal.addEventListener('abort', abort, { once: true })
  })
}
