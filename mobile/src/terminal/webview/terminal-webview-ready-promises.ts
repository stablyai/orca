import { useMemo } from 'react'

// Wait for init's generation-matched ready after render/layout so follow-up fitting and snapshot commit checks
// never mistake a stale generation's ready, a resize ready, or an aborted renderer for a committed snapshot.

const READY_TIMEOUT_MS = 3000

type PendingInitWaiter = {
  readonly generation: number
  readonly promise: Promise<boolean>
  resolve: (committed: boolean) => void
  readonly onCommitted?: (committed: boolean, generation: number) => void
}

export function createTerminalWebViewReadyPromises() {
  let nextGeneration = 0
  let lastCommittedGeneration: number | null = null
  let pending: PendingInitWaiter | null = null

  function settlePending(committed: boolean): void {
    const current = pending
    if (!current) {
      return
    }
    pending = null
    if (committed) {
      lastCommittedGeneration = current.generation
    }
    current.onCommitted?.(committed, current.generation)
    current.resolve(committed)
  }

  // Resolve superseded waiters as uncommitted before rearming so rapid re-init cannot pin fit chains or claim commit.
  function armReady(onCommitted?: (committed: boolean, generation: number) => void): number {
    settlePending(false)
    const generation = ++nextGeneration
    let resolveFn!: (committed: boolean) => void
    const promise = new Promise<boolean>((resolve) => {
      resolveFn = resolve
    })
    pending = {
      generation,
      promise,
      resolve: resolveFn,
      onCommitted
    }
    return generation
  }

  function resolveReady(receivedGeneration?: number): boolean {
    if (!pending) {
      return false
    }
    // Resize emits `{ type: 'ready', cols, rows }` with no generation; ignore it and stale init generations.
    if (typeof receivedGeneration !== 'number' || receivedGeneration !== pending.generation) {
      return false
    }
    settlePending(true)
    return true
  }

  // Aborts any in-flight init generation on WebView reload, crash, clear, or readiness reset.
  function abortReady(): number {
    lastCommittedGeneration = null
    settlePending(false)
    nextGeneration += 1
    return nextGeneration
  }

  function currentGeneration(): number {
    return nextGeneration
  }

  function committedGeneration(): number | null {
    return lastCommittedGeneration
  }

  async function awaitReady(): Promise<void> {
    const waiter = pending
    if (!waiter) {
      return
    }
    await new Promise<void>((resolve) => {
      let settled = false
      const timeout = setTimeout(() => {
        settled = true
        resolve()
      }, READY_TIMEOUT_MS)
      void waiter.promise.finally(() => {
        if (!settled) {
          clearTimeout(timeout)
          settled = true
          resolve()
        }
      })
    })
  }

  return {
    abortReady,
    armReady,
    awaitReady,
    committedGeneration,
    currentGeneration,
    resolveReady
  }
}

export function useTerminalWebViewReadyPromises() {
  return useMemo(() => createTerminalWebViewReadyPromises(), [])
}
