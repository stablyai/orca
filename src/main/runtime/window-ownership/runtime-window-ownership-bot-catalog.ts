import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { ItemGoneEvent } from '../../../shared/window-ownership/window-claim-mutations'
import {
  workspaceIdentityOf,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import type { Worktree } from '../../../shared/worktree/types'
import {
  folderWorkspaceKey,
  parseWorkspaceKey
} from '../../../shared/workspace/identity/workspace-scope'
import type { RuntimeStore } from '../construction/runtime-store-contract'

export function collectLocalBotIdsByHome(
  store: RuntimeStore | null
): Map<WorkspaceIdentity, string> {
  const existingBotIdsByHome = new Map<WorkspaceIdentity, string>()
  for (const bot of store?.getBots?.() ?? []) {
    const homeIdentity = workspaceIdentityOf(
      LOCAL_EXECUTION_HOST_ID,
      folderWorkspaceKey(bot.folderWorkspaceId)
    )
    existingBotIdsByHome.set(homeIdentity, bot.id)
  }
  return existingBotIdsByHome
}

export function hasCatalogBot(
  store: RuntimeStore | null,
  botsEnabled: boolean,
  hostId: ExecutionHostId,
  homeWorkspaceKey: string,
  botId: string
): boolean {
  if (!botsEnabled) {
    return false
  }
  if (hostId === LOCAL_EXECUTION_HOST_ID) {
    return (
      store
        ?.getBots?.()
        .some(
          (bot) =>
            bot.id === botId && folderWorkspaceKey(bot.folderWorkspaceId) === homeWorkspaceKey
        ) ?? false
    )
  }
  // Paired servers and shared bots live on runtime hosts whose catalog main does not own (§3.1 B3).
  return (
    parseExecutionHostId(hostId)?.kind === 'runtime' &&
    parseWorkspaceKey(homeWorkspaceKey)?.type === 'folder'
  )
}

export function prunePendingWorktreesForItemGone(
  pending: Map<WorkspaceIdentity, Worktree>,
  event: ItemGoneEvent
): void {
  if (event.kind === 'workspace') {
    pending.delete(workspaceIdentityOf(event.hostId, event.workspaceKey))
  } else if (event.kind === 'bot') {
    pending.delete(workspaceIdentityOf(event.hostId, event.homeWorkspaceKey))
  } else {
    for (const [identity, wt] of pending) {
      if (wt.hostId === event.hostId && wt.repoId === event.repoId) {
        pending.delete(identity)
      }
    }
  }
}
