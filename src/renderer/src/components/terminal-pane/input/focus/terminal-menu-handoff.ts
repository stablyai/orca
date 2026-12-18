export type SettleMenuTerminalCreate = (tabId: string | null) => void

type PendingCreate = {
  worktreeId: string | undefined
  claim: () => SettleMenuTerminalCreate
}

let pendingCreate: PendingCreate | undefined
let pendingSurface: { tabId: string; ready: () => void } | undefined

// Capture the reservation before host startup or imports can let a newer command overtake it.
export function registerMenuTerminalCreate(
  worktreeId: string | undefined,
  signal: AbortSignal,
  claim: PendingCreate['claim']
): () => void {
  const pending = { worktreeId, claim }
  pendingCreate = pending
  const stop = (): void => {
    if (pendingCreate === pending) {
      pendingCreate = undefined
    }
    signal.removeEventListener('abort', stop)
  }
  signal.addEventListener('abort', stop, { once: true })
  return stop
}

export function claimMenuTerminalCreate(worktreeId: string): SettleMenuTerminalCreate | undefined {
  return pendingCreate?.worktreeId === worktreeId ? pendingCreate.claim() : undefined
}

export function waitForMenuTerminalSurface(
  tabId: string,
  signal: AbortSignal,
  ready: () => void
): () => void {
  const pending = { tabId, ready }
  pendingSurface = pending
  const stop = (): void => {
    if (pendingSurface === pending) {
      pendingSurface = undefined
    }
    signal.removeEventListener('abort', stop)
  }
  signal.addEventListener('abort', stop, { once: true })
  return stop
}

export function notifyMenuTerminalSurface(tabId: string): void {
  if (pendingSurface?.tabId === tabId) {
    pendingSurface.ready()
  }
}
