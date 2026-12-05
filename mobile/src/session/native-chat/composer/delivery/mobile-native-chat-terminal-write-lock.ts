// Reject overlapping write sequences per host terminal to prevent interleaved bytes; module scope survives screens sharing the PTY.
/** `command`: an option command; everything else (a message, an answer, a key) reaches the agent as input. */
export type MobileNativeChatTerminalWriteKind = 'input' | 'command'

const writeInFlightTerminals = new Map<string, MobileNativeChatTerminalWriteKind>()
const releaseWaiters = new Map<string, Set<() => void>>()

export function acquireMobileNativeChatTerminalWrite(
  terminal: string,
  kind: MobileNativeChatTerminalWriteKind = 'input'
): boolean {
  if (writeInFlightTerminals.has(terminal)) {
    return false
  }
  writeInFlightTerminals.set(terminal, kind)
  return true
}

export function releaseMobileNativeChatTerminalWrite(terminal: string): void {
  writeInFlightTerminals.delete(terminal)
  const waiters = releaseWaiters.get(terminal)
  releaseWaiters.delete(terminal)
  for (const wake of waiters ?? []) {
    wake()
  }
}

/** Waits until no write holds `terminal`, or `timeoutMs` passes. Returns what held it when the wait
 *  began (null when it was free), or 'timeout'. */
export function waitForMobileNativeChatTerminalWrite(
  terminal: string,
  timeoutMs: number
): Promise<MobileNativeChatTerminalWriteKind | 'timeout' | null> {
  const holder = writeInFlightTerminals.get(terminal)
  if (!holder) {
    return Promise.resolve(null)
  }
  return new Promise((resolve) => {
    const waiters = releaseWaiters.get(terminal) ?? new Set<() => void>()
    releaseWaiters.set(terminal, waiters)
    const wake = (): void => {
      clearTimeout(timer)
      resolve(holder)
    }
    const timer = setTimeout(() => {
      waiters.delete(wake)
      resolve('timeout')
    }, timeoutMs)
    waiters.add(wake)
  })
}
