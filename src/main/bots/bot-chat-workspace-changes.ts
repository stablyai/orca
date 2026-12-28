import type { BotChatWorkspaceLink } from '../../shared/bots/chat-tree/bot-chat-tree'
import {
  parseWorkspaceKey,
  worktreeWorkspaceKey
} from '../../shared/workspace/identity/workspace-scope'
import { WORKSPACE_LINEAGE_DOMAINS } from '../persistence/profile-save-domains'
import { getRepoIdFromWorktreeId } from '../../shared/worktree/id'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import { isActiveFolderParent } from '../runtime/workspaces/catalog/local-project-workspace-roots'

// Compare the effective parent of the saved instance, including folders archived in place.
function savedParent(store: RuntimeStore | null, id: string, instanceId: string) {
  const key = worktreeWorkspaceKey(id)
  const cross = store?.getCrossStoreWorkspaceLineage?.(key)
  if (cross?.childInstanceId === instanceId) {
    return cross
  }
  const same = store?.getWorkspaceLineage?.(key)
  if (
    same?.childWorkspaceKey === key &&
    (!same.childInstanceId || same.childInstanceId === instanceId)
  ) {
    const parent = parseWorkspaceKey(same.parentWorkspaceKey)
    return parent?.type === 'folder' &&
      !isActiveFolderParent(store, parent.folderWorkspaceId, same.parentInstanceId)
      ? undefined
      : same
  }
  const legacy = store?.getWorktreeLineage?.(id)
  return legacy?.worktreeInstanceId === instanceId ? legacy : undefined
}

type WatchedWorkspace = { instanceId: string; parent: ReturnType<typeof savedParent> }

function hasLocalParent({ parent }: WatchedWorkspace, id: string) {
  if (!parent || 'parent' in parent) {
    return false
  }
  return 'parentWorktreeId' in parent
    ? parent.parentWorktreeId === id
    : parent.parentWorkspaceKey === worktreeWorkspaceKey(id)
}

/** Only bots with a saved placement for this host's workspace can have a different tree. */
export function watchLinkedBotWorkspaces(
  store: RuntimeStore | null,
  publish: (ids: string[]) => void
) {
  const watched = new Map<string, Map<string, WatchedWorkspace>>()
  const collectChanged = (
    affected: Set<string>,
    hostId: string,
    workspaceId: string,
    previous?: string,
    next?: string
  ) => {
    if (hostId !== 'local') {
      return
    }
    for (const [bot, workspaces] of watched) {
      const own = workspaces.get(workspaceId)
      if (own && (own.instanceId === previous || own.instanceId === next)) {
        affected.add(bot)
      } else if (
        previous !== next &&
        [...workspaces.values()].some((workspace) => hasLocalParent(workspace, workspaceId))
      ) {
        affected.add(bot)
      }
    }
  }
  store?.onWorktreeMetaWritten?.(({ hostId, worktreeId, previous, next }) => {
    if (
      previous?.instanceId !== next.instanceId ||
      previous?.isArchived !== next.isArchived ||
      Boolean(previous?.botOwner && !previous.botOwner.released) !==
        Boolean(next.botOwner && !next.botOwner.released)
    ) {
      const affected = new Set<string>()
      collectChanged(affected, hostId, worktreeId, previous?.instanceId, next.instanceId)
      if (affected.size) {
        publish([...affected])
      }
    }
  })
  store?.onStateWritten?.((domains, options) => {
    const folderMayHaveChanged =
      domains?.includes('folderWorkspaces') && !options?.preservesUnreadState
    const checkLineage =
      !domains ||
      folderMayHaveChanged ||
      WORKSPACE_LINEAGE_DOMAINS.some((domain) => domains.includes(domain))
    const repo = options?.worktreeVisibilityRepo
    const visibilityRepoId = repo?.hostId === 'local' ? repo.id : undefined
    if (!checkLineage && !options?.removedWorktreeInstances?.length && !visibilityRepoId) {
      return
    }
    const affected = new Set<string>()
    for (const removed of options?.removedWorktreeInstances ?? []) {
      collectChanged(affected, removed.executionHostId, removed.worktreeId, removed.instanceId)
    }
    for (const [bot, workspaces] of watched) {
      for (const [id, workspace] of workspaces) {
        if (
          visibilityRepoId &&
          getRepoIdFromWorktreeId(id) === visibilityRepoId &&
          store.peekWorktreeMetaForHost?.(id, 'local')?.instanceId === workspace.instanceId
        ) {
          affected.add(bot)
        }
        if (!checkLineage) {
          continue
        }
        const parent = savedParent(store, id, workspace.instanceId)
        if (parent !== workspace.parent) {
          workspace.parent = parent
          affected.add(bot)
        }
      }
    }
    if (affected.size) {
      publish([...affected])
    }
  })
  return (botId: string, links: readonly BotChatWorkspaceLink[]) => {
    if (!links.length) {
      watched.delete(botId)
      return
    }
    watched.set(
      botId,
      new Map(
        links.map(({ workspaceId, instanceId }) => [
          workspaceId,
          { instanceId, parent: savedParent(store, workspaceId, instanceId) }
        ])
      )
    )
  }
}
