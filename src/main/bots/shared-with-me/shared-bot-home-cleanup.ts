// Before a shared agent was a paired server's agent, this computer kept a home of its own for each
// one: a folder workspace in the Bots group over `<userData>/shared-agents/<shareId>`. Its chats now
// open in the agent's home on its owner's computer, so those homes go, once, at startup.
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { SharedBotHostStore } from './shared-bot-host-store'

export type SharedBotHomeCleanupDeps = {
  userDataPath: string
  store: SharedBotHostStore
  folderWorkspaceIds: () => readonly string[]
  /** The app's own delete: its tabs, terminals and session state go with it. */
  deleteFolderWorkspace: (id: string) => Promise<unknown>
}

/** Removes each kept share's old home and the folder they lived in; a no-op once they are gone. */
export async function removeOldSharedBotHomes(deps: SharedBotHomeCleanupDeps): Promise<void> {
  const workspaces = new Set(deps.folderWorkspaceIds())
  let kept = false
  const tryDelete = async (workspaceId: string): Promise<boolean> => {
    if (!workspaces.has(workspaceId)) {
      return true
    }
    try {
      await deps.deleteFolderWorkspace(workspaceId)
      workspaces.delete(workspaceId)
      return true
    } catch (error) {
      // Kept, so the next start tries again.
      console.warn('[shared-agents] could not remove an old shared agent home', error)
      kept = true
      return false
    }
  }
  const clearedPending: string[] = []
  try {
    for (const workspaceId of deps.store.pendingHomeWorkspaceIds()) {
      if (await tryDelete(workspaceId)) {
        clearedPending.push(workspaceId)
      }
    }
    if (clearedPending.length > 0) {
      deps.store.clearPendingHomeWorkspaceIds(clearedPending)
      clearedPending.length = 0
    }
    for (const { shareId, homeWorkspaceId } of deps.store.list()) {
      if (homeWorkspaceId === undefined || !(await tryDelete(homeWorkspaceId))) {
        continue
      }
      // Read again: the share may have changed or ended while its home was deleted.
      const current = deps.store.get(shareId)
      if (current) {
        const { homeWorkspaceId: _removed, ...rest } = current
        deps.store.put(rest)
      }
      clearedPending.push(homeWorkspaceId)
    }
  } finally {
    if (clearedPending.length > 0) {
      deps.store.clearPendingHomeWorkspaceIds(clearedPending)
    }
  }
  if (!kept && deps.store.pendingHomeWorkspaceIds().length === 0) {
    await rm(join(deps.userDataPath, 'shared-agents'), { recursive: true, force: true })
  }
}
