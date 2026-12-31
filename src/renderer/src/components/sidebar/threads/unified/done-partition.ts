import type { AgentStatusProjection } from '@/store/slices/agent-status/projection/agent-status-projection'
import { parseAgentStatusPaneIdentity } from '#shared/agent-status/identity/agent-status-worktree-attribution'
import type { SidebarThread } from '../thread-record'
import { isThreadRunning } from './thread-archive-rule'

export function createDonePartition(projection: AgentStatusProjection) {
  let cursor = projection.changeCursor()
  let previous: readonly SidebarThread[] | undefined
  let previousWaiting: ReadonlyMap<string, unknown> | undefined
  let partition: { running: SidebarThread[]; archivedOpen: SidebarThread[] } | undefined
  const busy = new Map<string, boolean>()
  const paths = new Map<string, string[]>()
  const owners = new Map<string, Set<string>>()

  function forget(root: string) {
    for (const key of paths.get(root) ?? []) {
      const roots = owners.get(key)
      roots?.delete(root)
      if (!roots?.size) {
        owners.delete(key)
      }
    }
    paths.delete(root)
    busy.delete(root)
  }

  function refresh(root: string) {
    forget(root)
    const path: string[] = []
    const running = isThreadRunning(projection, root, (key) => {
      if (key === root) {
        return
      }
      path.push(key)
      let roots = owners.get(key)
      if (!roots) {
        roots = new Set()
        owners.set(key, roots)
      }
      roots.add(root)
    })
    if (path.length) {
      paths.set(root, path)
    }
    busy.set(root, running)
  }

  return (done: readonly SidebarThread[], waiting: ReadonlyMap<string, unknown> | undefined) => {
    const next = projection.changeCursor()
    let changed = previous !== done || previousWaiting !== waiting
    if (next !== cursor && busy.size) {
      const changes = projection.changesSince(cursor)
      if (!changes) {
        busy.clear()
        paths.clear()
        owners.clear()
        changed = true
      } else {
        const dirty = new Set<string>()
        for (const key of changes) {
          const tabId = parseAgentStatusPaneIdentity(key)?.tabId
          if (tabId) {
            for (const tabKey of [`shell-${tabId}`, `launch-${tabId}`]) {
              if (busy.has(tabKey)) {
                dirty.add(tabKey)
              }
            }
          }
          // Check both the old walk and the new ancestry when a worker moves.
          owners.get(key)?.forEach((root) => dirty.add(root))
          let current: string | undefined = key
          while (current) {
            if (busy.has(current)) {
              dirty.add(current)
            }
            current = projection.display.parent(current)
          }
        }
        for (const root of dirty) {
          const before = busy.get(root)
          refresh(root)
          changed ||= before !== busy.get(root)
        }
      }
    }
    cursor = next
    if (!changed && partition) {
      return partition
    }
    if (previous !== done && busy.size) {
      const retained = new Set(done.map((row) => row.paneKey))
      for (const root of busy.keys()) {
        if (!retained.has(root)) {
          forget(root)
        }
      }
    }
    const running: SidebarThread[] = []
    const archivedOpen: SidebarThread[] = []
    for (const thread of done) {
      const key = thread.paneKey
      if (!busy.has(key)) {
        refresh(key)
      }
      const list = waiting?.has(key) || busy.get(key) ? running : archivedOpen
      list.push(thread)
    }
    previous = done
    previousWaiting = waiting
    partition = { running, archivedOpen }
    return partition
  }
}
