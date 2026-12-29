import type { WorkspaceStatusDefinition } from '#shared/worktree/types'
import type { HostUiReply } from '#shared/rpc-contract/client-ui/client-ui-rpc-results'
import { cloneDefaultWorkspaceStatuses } from '#shared/workspace/status/workspace-statuses'
import { readJson, writeJson } from '../web-storage'

export type WebHostUiReply = HostUiReply & { runtimeId: string }

type Snapshot = {
  statuses?: WorkspaceStatusDefinition[]
  runtimeId?: string
  revision?: HostUiReply['workspaceStatusesRevision']
  read: number
  write: number
}

function compareRevisions(a: Snapshot, b: Snapshot) {
  return a.runtimeId && a.runtimeId === b.runtimeId && a.revision && b.revision
    ? a.revision.sequence - b.revision.sequence
    : undefined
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
    if (saved) {
      const comparison = compareRevisions(saved, stored)
      if (
        comparison === undefined
          ? stored.write <= saved.write && stored.read <= saved.read
          : comparison >= 0
      ) {
        return saved
      }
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
      const { read, write, runtimeId } = current(name)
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
      return { order: sequence, write, runtimeId }
    })
    return async (
      kind: 'read' | 'write',
      statuses: WorkspaceStatusDefinition[],
      reply?: Partial<WebHostUiReply>
    ) => {
      const { order, write, runtimeId } = await ticket
      return withCacheLock(name, () => {
        if (name !== key()) {
          return
        }
        const latest = current(name)
        const next = {
          ...latest,
          statuses,
          runtimeId: reply?.runtimeId,
          revision: reply?.workspaceStatusesRevision,
          [kind]: Math.max(latest[kind], order)
        }
        const comparison = compareRevisions(next, latest)
        if (comparison !== undefined) {
          if (comparison <= 0) {
            return
          }
        } else if (next.runtimeId && next.runtimeId !== latest.runtimeId) {
          // Reconnect can reverse send order. A third (or unknown) starting process needs a fresh read.
          if (runtimeId !== latest.runtimeId) {
            return runtimeId === next.runtimeId ? undefined : ('refresh' as const)
          }
        } else if (
          kind === 'read' ? latest.write !== write || latest.read >= order : latest.write >= order
        ) {
          return
        } else if (kind === 'write' && latest.read > order) {
          // An older host cannot tell us which overlapping request it served last.
          return 'refresh' as const
        }
        try {
          writeJson(name, next)
          memory.delete(name)
        } catch (error) {
          memory.set(name, next)
          console.warn('Could not cache workspace statuses', error)
        }
        return undefined
      })
    }
  }

  return { read, begin }
}
