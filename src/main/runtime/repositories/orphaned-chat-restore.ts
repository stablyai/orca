import type { Repo } from '../../../shared/repository/repo-types'
import {
  getRepoExecutionHostId,
  isRepoOnCatalogHost
} from '../../../shared/execution-host/execution-host'
import { getRepoIdFromWorktreeId } from '../../../shared/worktree/id'
import { planOrphanedChatRekeys } from './orphaned-chat-rekey'
import {
  commitWorkspaceSessionRekeys,
  peekActiveAgentSessionRecordStore
} from '../session-tabs/chat/migrated-folder-workspace-rekey'
import { getLocalProjectWorktreeGitOptions } from '../../workspaces/execution-host/project-runtime-git-options'
import type { ProjectRuntimeResolutionStore } from '../../workspaces/execution-host/local-project-runtime-resolution'
import {
  forgetRemovedProject,
  readProjectIdentity,
  settledRemovedProjects
} from './removed-project-ledger'

type ProjectStore = ProjectRuntimeResolutionStore & {
  getRepo: (repoId: string) => Repo | undefined
}

/** Moves a removed copy's saved chats onto a newly added project once its whole add flow has committed; never throws. */
export async function restoreOrphanedChats(store: ProjectStore, repo: Repo): Promise<void> {
  try {
    // Only this machine's removals are recorded; another host's path means nothing on this disk.
    if (!isRepoOnCatalogHost(repo)) {
      return
    }
    // A removed id that is live again keeps its chats.
    const candidates = (await settledRemovedProjects(repo, await readProjectIdentity(repo))).filter(
      (tombstone) => !store.getRepo(tombstone.repoId)
    )
    if (candidates.length === 0) {
      return
    }
    // Read again: the folder may have been replaced while the removal settled.
    const identity = await readProjectIdentity(repo)
    // The re-added project may itself have been removed while we waited.
    if (!store.getRepo(repo.id)) {
      return
    }
    const chatStore = peekActiveAgentSessionRecordStore()
    if (!chatStore || chatStore.readOnly) {
      return
    }
    const rekeys = planOrphanedChatRekeys(chatStore.listRecords(), candidates, repo, identity)
    if (rekeys.length === 0) {
      return
    }
    // Every target is a `<repoId>::<path>` id of this local project: where a new chat in it would run.
    const executionHostId = getRepoExecutionHostId(repo)
    const wslDistro = getLocalProjectWorktreeGitOptions(store, repo).wslDistro ?? null
    await commitWorkspaceSessionRekeys(chatStore, rekeys, (workspaceId) => ({
      executionHostId,
      wslDistro,
      workspaceId,
      workspaceKind: 'git-worktree'
    }))
    for (const repoId of new Set(rekeys.map(([fromId]) => getRepoIdFromWorktreeId(fromId)))) {
      forgetRemovedProject(repoId)
    }
  } catch (error) {
    console.warn('[projects] could not restore saved chats for the re-added project', error)
  }
}
