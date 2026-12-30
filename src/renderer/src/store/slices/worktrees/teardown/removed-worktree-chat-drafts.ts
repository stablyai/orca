import { retireNativeChatComposerSubmissionsWhere } from '@/store/native-chat/drafts/native-chat-composer-draft-memory'
import {
  nativeChatLaunchPromptDraftOwner,
  launchDraftSource
} from '@/store/native-chat/drafts/native-chat-launch-draft-source'
import { getRepoIdFromWorktreeId } from '../../../../../../shared/worktree/id'
import type { AppState } from '../../../types'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { isWslMovedFolderChat } from '../../../repos/wsl-moved-folder-chats'
import type { NativeChatComposerDraftOwner } from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import {
  deleteNativeChatComposerDraft,
  deleteNativeChatComposerDraftsForTab,
  deleteNativeChatComposerDraftsOwnedBy
} from '@/store/native-chat/drafts/native-chat-composer-draft-removal'
import {
  approvalWordsDraftScopeKey,
  questionAnswerDraftScopeKey,
  structuredAgentSessionDraftScopeKey,
  structuredAgentSessionIdOfDraftScope
} from '@/store/native-chat/drafts/native-chat-draft-scope'
import {
  clearNativeChatPendingAttachments,
  dropNativeChatPendingAttachmentsForTab,
  dropNativeChatPendingAttachmentsOwnedBy
} from '@/store/native-chat/attachments/native-chat-pending-attachment-cache'

/** Include owner-tagged open/closed drafts plus tab conversation/pane keys written before owner attribution existed. */
export type WorkspaceChatDraftKeys = {
  readonly owners: readonly NativeChatComposerDraftOwner[]
  readonly conversations: readonly string[]
  readonly terminalTabIds: readonly string[]
}

/** Capture before delete RPC; host announcements may purge tab lists before the reply. */
export function captureWorkspaceChatDraftKeys(
  state: Pick<AppState, 'tabsByWorktree' | 'unifiedTabsByWorktree'> &
    Partial<Pick<AppState, 'wslMovedProjects'>>,
  workspaces: readonly {
    readonly workspaceId: string
    readonly executionHostId: ExecutionHostId | null | undefined
    /** Limits the tab-found keys to these tab/conversation ids, for an id another host also holds. */
    readonly onlyEntityIds?: ReadonlySet<string>
  }[]
): WorkspaceChatDraftKeys {
  const owners: NativeChatComposerDraftOwner[] = []
  const conversations: string[] = []
  const terminalTabIds: string[] = []
  for (const { workspaceId, executionHostId, onlyEntityIds } of workspaces) {
    const included = (entityId: string): boolean => !onlyEntityIds || onlyEntityIds.has(entityId)
    if (executionHostId) {
      owners.push({ workspaceId, executionHostId })
    }
    for (const tab of state.unifiedTabsByWorktree[workspaceId] ?? []) {
      if (
        tab.contentType === 'agent-session' &&
        included(tab.entityId) &&
        // Deleting the host's workspace keeps the chats that run on this computer.
        (executionHostId === LOCAL_EXECUTION_HOST_ID ||
          !isWslMovedFolderChat(state.wslMovedProjects, workspaceId, tab))
      ) {
        conversations.push(structuredAgentSessionDraftScopeKey(tab.entityId))
      }
    }
    for (const tab of state.tabsByWorktree[workspaceId] ?? []) {
      if (included(tab.id)) {
        terminalTabIds.push(tab.id)
      }
    }
  }
  return { owners, conversations, terminalTabIds }
}

/** Delete only after success, including in-flight upload chips or their later settlement can resurrect drafts. */
export function deleteWorkspaceChatDrafts(
  keys: WorkspaceChatDraftKeys,
  options?: { preserveUnsentChatDrafts?: boolean }
): void {
  const preserve = options?.preserveUnsentChatDrafts === true
  for (const owner of keys.owners) {
    deleteNativeChatComposerDraftsOwnedBy(owner, options)
    if (!preserve) {
      dropNativeChatPendingAttachmentsOwnedBy(owner)
    }
  }
  for (const key of keys.conversations) {
    deleteNativeChatComposerDraft(key, options)
    if (!preserve) {
      clearNativeChatPendingAttachments(key)
    }
    const sessionId = structuredAgentSessionIdOfDraftScope(key)
    if (sessionId !== null) {
      deleteNativeChatComposerDraft(questionAnswerDraftScopeKey(sessionId))
      deleteNativeChatComposerDraft(approvalWordsDraftScopeKey(sessionId))
    }
  }
  for (const tabId of keys.terminalTabIds) {
    deleteNativeChatComposerDraftsForTab(tabId, options)
    if (!preserve) {
      dropNativeChatPendingAttachmentsForTab(tabId)
    }
  }
}

/** Committed deletion revokes only the new automatic return writer; saved cleanup remains ordinary. */
export function deleteWorkspaceChatDraftOwners(
  keys: WorkspaceChatDraftKeys,
  additionally?: (owner: NativeChatComposerDraftOwner, scope: string) => boolean
): void {
  const owners = new Set(
    keys.owners.map((owner) => JSON.stringify([owner.executionHostId, owner.workspaceId]))
  )
  retireNativeChatComposerSubmissionsWhere((scope, draft) => {
    const owner =
      launchDraftSource(scope) ?? nativeChatLaunchPromptDraftOwner(scope) ?? draft?.owner
    return (
      !!owner &&
      (owners.has(JSON.stringify([owner.executionHostId, owner.workspaceId])) ||
        additionally?.(owner, scope) === true)
    )
  })
}
export function deleteProjectChatDrafts(projectId: string, executionHostId: ExecutionHostId): void {
  deleteWorkspaceChatDraftOwners(
    { owners: [], conversations: [], terminalTabIds: [] },
    (owner) =>
      owner.executionHostId === executionHostId &&
      getRepoIdFromWorktreeId(owner.workspaceId) === projectId
  )
}
