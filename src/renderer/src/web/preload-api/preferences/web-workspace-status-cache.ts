import type { WorkspaceStatusDefinition } from '#shared/worktree/types'
import { cloneDefaultWorkspaceStatuses } from '#shared/workspace/status/workspace-statuses'
import { readJson, writeJson } from '../web-storage'

type Snapshot = {
  statuses?: WorkspaceStatusDefinition[]
  read: number
  write: number
}

// Only serialize the short storage operations. A slow RPC must not block other tabs.
async function withCacheLock<T>(key: string, operation: () => T): Promise<T> {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks
  if (!locks) {
    return operation()
  }
  try {
    return await locks.request(key, operation)
  } catch (error) {
    if (!(error instanceof DOMException && error.name === 'SecurityError')) {
      throw error
    }
    return operation()
  }
}

export function createWebWorkspaceStatusCache(activeHost: () => string | undefined) {
  const key = () => `orca.web.workspaceStatuses.v1:${activeHost() ?? 'unpaired'}`
  const memory = new Map<string, Snapshot>()
  let sequence = 0

  function current(name: string): Snapshot {
    const saved = memory.get(name)
    let stored: Snapshot
    try {
      stored = readJson<Snapshot>(name, { read: 0, write: 0 })
    } catch {
      return saved ?? { read: 0, write: 0 }
    }
    if (saved && stored.write <= saved.write && stored.read <= saved.read) {
      return saved
    }
    memory.delete(name)
    return stored
  }

  function read() {
    const { statuses } = current(key())
    return Array.isArray(statuses) ? statuses : cloneDefaultWorkspaceStatuses()
  }

  function begin() {
    const name = key()
    const ticket = withCacheLock(name, () => {
      const { read, write } = current(name)
      const counter = `${name}:sequence`
      sequence = Math.max(sequence, read, write) + 1
      try {
        const shared = Number(window.localStorage.getItem(counter))
        if (Number.isSafeInteger(shared) && shared >= sequence) {
          sequence = shared + 1
        }
        window.localStorage.setItem(counter, String(sequence))
      } catch {
        // A full cache still permits ordering requests in this tab.
      }
      return { order: sequence, write }
    })
    return async (kind: 'read' | 'write', statuses: WorkspaceStatusDefinition[]) => {
      const { order, write } = await ticket
      await withCacheLock(name, () => {
        if (name !== key()) {
          return
        }
        const latest = current(name)
        if (
          kind === 'read' ? latest.write !== write || latest.read >= order : latest.write >= order
        ) {
          return
        }
        const next = { ...latest, statuses, [kind]: order }
        try {
          writeJson(name, next)
          memory.delete(name)
        } catch (error) {
          memory.set(name, next)
          console.warn('Could not cache workspace statuses', error)
        }
      })
    }
  }

  return { read, begin }
}
