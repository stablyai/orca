import { AsyncLocalStorage } from 'node:async_hooks'

export type RetitleOpenTab = (workspaceId: string, sessions: string | ReadonlySet<string>) => void

type Batch = Map<RetitleOpenTab, Map<string, Set<string>>>
const pending = new AsyncLocalStorage<{ batch: Batch | null }>()

export function retitleOpenTab(
  retitle: RetitleOpenTab,
  workspaceId: string,
  sessionId: string
): void {
  const batch = pending.getStore()?.batch
  if (!batch) {
    retitle(workspaceId, sessionId)
    return
  }
  const workspaces = batch.get(retitle) ?? new Map<string, Set<string>>()
  batch.set(retitle, workspaces)
  const ids = workspaces.get(workspaceId) ?? new Set<string>()
  ids.add(sessionId)
  workspaces.set(workspaceId, ids)
}

export async function batchConversationTabTitles(apply: () => Promise<void>): Promise<void> {
  const batch: Batch = new Map()
  const scope: { batch: Batch | null } = { batch }
  try {
    await pending.run(scope, apply)
  } finally {
    scope.batch = null
    // Publish committed names even when a later record failed.
    for (const [retitle, workspaces] of batch) {
      for (const [workspaceId, ids] of workspaces) {
        retitle(workspaceId, ids)
      }
    }
  }
}
