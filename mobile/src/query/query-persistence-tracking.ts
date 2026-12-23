import type { PersistedQuery } from '@tanstack/query-persist-client-core'
import { replaceEqualDeep } from '@tanstack/react-query'
import type { OrcaQueryStorage } from '../device-store/query-storage'

export type InFlightGuardHandle = {
  isCurrent(): boolean
  release(): void
}

// Tracks only in-flight persist/restore ops per queryHash; evict() bumps the active epoch
// so stale async completions no-op, and entries delete once their last in-flight op settles.
export function createInFlightEvictionGuards<TRecord extends object>() {
  type Guard = { epoch: number; count: number }
  type Token = { readonly guard: Guard; readonly epoch: number; released: boolean }

  const guards = new Map<string, Guard>()
  const pendingPersist = new Map<string, Token[]>()
  const recordTokens = new WeakMap<TRecord, Token>()

  function begin(queryHash: string): { token: Token; release: () => void } {
    let guard = guards.get(queryHash)
    if (!guard) {
      guard = { epoch: 0, count: 0 }
      guards.set(queryHash, guard)
    }
    guard.count += 1
    const token: Token = { guard, epoch: guard.epoch, released: false }
    return {
      token,
      release: () => {
        if (token.released) {
          return
        }
        token.released = true
        guard.count -= 1
        if (guard.count === 0 && guards.get(queryHash) === guard) {
          guards.delete(queryHash)
        }
      }
    }
  }

  function isCurrent(token: Token | undefined): boolean {
    return token !== undefined && !token.released && token.guard.epoch === token.epoch
  }

  return {
    beginRestore(queryHash: string): InFlightGuardHandle {
      const { token, release } = begin(queryHash)
      return { isCurrent: () => isCurrent(token), release }
    },
    beginPersist(queryHash: string): () => void {
      const { token, release } = begin(queryHash)
      const queue = pendingPersist.get(queryHash)
      if (queue) {
        queue.push(token)
      } else {
        pendingPersist.set(queryHash, [token])
      }
      return () => {
        const queued = pendingPersist.get(queryHash)
        if (queued) {
          const index = queued.indexOf(token)
          if (index !== -1) {
            queued.splice(index, 1)
          }
          if (queued.length === 0) {
            pendingPersist.delete(queryHash)
          }
        }
        release()
      }
    },
    // Claims the queued token before running `build` so a throw during serialization cannot leak it to a later write.
    claimPersistRecord(queryHash: string, build: () => TRecord): TRecord {
      const queued = pendingPersist.get(queryHash)
      const token = queued?.shift()
      if (queued && queued.length === 0) {
        pendingPersist.delete(queryHash)
      }
      const record = build()
      if (token) {
        recordTokens.set(record, token)
      }
      return record
    },
    isRecordCurrent(record: TRecord): boolean {
      return isCurrent(recordTokens.get(record))
    },
    evict(queryHash: string): void {
      const guard = guards.get(queryHash)
      if (guard) {
        guard.epoch += 1
      }
    }
  }
}

export function createBoundedKeySet(maxSize: number) {
  const keys = new Set<string>()
  return {
    add(key: string): void {
      if (keys.has(key)) {
        return
      }
      if (keys.size >= maxSize) {
        const oldest = keys.values().next().value
        if (oldest !== undefined) {
          keys.delete(oldest)
        }
      }
      keys.add(key)
    },
    has: (key: string): boolean => keys.has(key),
    delete: (key: string): boolean => keys.delete(key),
    clear: (): void => keys.clear()
  }
}

export function createStoredDataCache() {
  const lastStored = new Map<string, { readonly source: unknown; readonly stored: unknown }>()
  return {
    resolve(queryHash: string, data: unknown, strip?: (value: unknown) => unknown): unknown {
      const last = lastStored.get(queryHash)
      if (last !== undefined && last.source === data) {
        return last.stored
      }
      const stripped = strip ? strip(data) : data
      // Same content as the last write keeps its object, which the storage skips writing again.
      const stored = replaceEqualDeep(last?.stored, stripped)
      lastStored.set(queryHash, { source: data, stored })
      return stored
    },
    delete: (queryHash: string): boolean => lastStored.delete(queryHash)
  }
}

export function createGatedQueryStorage(
  storage: OrcaQueryStorage,
  inFlight: { isRecordCurrent(record: PersistedQuery): boolean },
  settledAt: ReadonlyMap<string, number>
): OrcaQueryStorage {
  return {
    ...storage,
    setItem(key, query) {
      if (
        !inFlight.isRecordCurrent(query) ||
        query.state.dataUpdatedAt < (settledAt.get(query.queryHash) ?? 0)
      ) {
        return
      }
      return storage.setItem(key, query)
    }
  }
}
