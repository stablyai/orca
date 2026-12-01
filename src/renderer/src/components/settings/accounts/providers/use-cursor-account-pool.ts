import { useCallback, useEffect, useState } from 'react'
import type { CursorAccountPoolState } from '../../../../../../shared/cursor-accounts/cursor-account-pool-state'

let current: CursorAccountPoolState | null = null
let inflight: Promise<void> | null = null
const listeners = new Set<() => void>()

function publish(state: CursorAccountPoolState): void {
  current = state
  for (const listener of listeners) {
    listener()
  }
}

function listFailure(error: unknown): CursorAccountPoolState {
  const message = error instanceof Error ? error.message : 'Could not update the Cursor accounts.'
  if (current?.supported) {
    return { ...current, error: message }
  }
  return {
    supported: true,
    accounts: [],
    consumingId: null,
    soonestResetAtMs: null,
    sharedPool: false,
    error: message
  }
}

export function reloadCursorAccountPool(): Promise<void> {
  if (!inflight) {
    inflight = Promise.resolve()
      .then(() => window.api.cursorAccounts.list())
      .then(publish)
      .catch((error: unknown) => publish(listFailure(error)))
      .finally(() => {
        inflight = null
      })
  }
  return inflight
}

export function useCursorAccountPool() {
  const [state, setState] = useState(current)
  useEffect(() => {
    const listener = (): void => setState(current)
    listeners.add(listener)
    const unsubscribe = window.api.cursorAccounts.onChanged(publish)
    if (!current) {
      void reloadCursorAccountPool()
    }
    return () => {
      listeners.delete(listener)
      unsubscribe()
    }
  }, [])

  const run = useCallback(async (work: () => Promise<CursorAccountPoolState>) => {
    try {
      publish(await work())
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Could not update the Cursor accounts.'
      if (current?.supported) {
        publish({ ...current, error: message })
      }
    }
  }, [])

  return {
    loading: state === null,
    supported: state?.supported === true,
    state,
    reload: reloadCursorAccountPool,
    reorder: (ids: string[]) => run(() => window.api.cursorAccounts.reorder(ids)),
    logout: (id: string) => run(() => window.api.cursorAccounts.logout(id)),
    remove: (id: string) => run(() => window.api.cursorAccounts.remove(id)),
    add: () => run(() => window.api.cursorAccounts.add()),
    cancelAdd: () => window.api.cursorAccounts.cancelAdd(),
    refresh: (id: string) => run(() => window.api.cursorAccounts.refresh(id))
  }
}

export type CursorAccountPoolModel = ReturnType<typeof useCursorAccountPool>
