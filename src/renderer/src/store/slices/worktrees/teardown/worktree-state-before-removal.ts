import type { TerminalNoticeLifetime } from '@/components/terminal-pane/provider-notices/terminal-notice-lifetime'
import { captureWorktreeTerminalNoticeRemoval } from '../../../terminals/retirement/terminal-notice-removal'
import type { TerminalTabRetirementState } from '../../../terminals/retirement/terminal-tab-retirement'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import {
  captureWorkspaceChatDraftKeys,
  deleteWorkspaceChatDraftOwners,
  type WorkspaceChatDraftKeys
} from './removed-worktree-chat-drafts'
import type { ArchivedWorktreeChatEntry } from '../../../../../../shared/archived-worktree-chats/archived-worktree-chat-types'
import { getRepoIdFromWorktreeId } from '../../../../../../shared/worktree/id'
import type { AppState } from '../../../types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { selectWorktreesByRepo } from '../../../workspaces/catalog/workspace-record-fields'
import { captureWorktreeNativeChatsForArchive } from '@/features/archived-worktree-chats/capture-worktree-native-chats'
import { useArchivedWorktreeChatsStore } from '@/features/archived-worktree-chats/archived-worktree-chats-store'

/** What the teardown needs from the worktree's tab lists, which a listing refresh started during
 *  the removal round trip can drop before the teardown runs. */
export type WorktreeStateBeforeRemoval = {
  readonly terminalNotices: readonly TerminalNoticeLifetime[]
  readonly terminalPtyIds: readonly string[]
  readonly chatDraftKeys: WorkspaceChatDraftKeys
  readonly archivedNativeChats: readonly ArchivedWorktreeChatEntry[]
}

export function captureWorktreeStateBeforeRemoval(
  state: Omit<TerminalTabRetirementState, 'worktreesByRepo'> &
    Partial<Pick<AppState, 'agentStatusByPaneKey'>> & {
      worktreesByRepo?: Record<
        string,
        readonly (Pick<Worktree, 'id' | 'repoId' | 'hostId'> &
          Partial<
            Pick<Worktree, 'displayName' | 'branch' | 'path' | 'runtimeOwnerEnvironmentId'>
          >)[]
      >
    },
  worktreeId: string,
  executionHostId: ExecutionHostId | undefined,
  options?: { archiveNativeChats?: boolean }
): WorktreeStateBeforeRemoval {
  const worktreesByRepo = selectWorktreesByRepo(state)
  const worktree =
    options?.archiveNativeChats !== false && worktreesByRepo && state.agentStatusByPaneKey
      ? ((worktreesByRepo[getRepoIdFromWorktreeId(worktreeId)] ?? []).find(
          (candidate) =>
            candidate.id === worktreeId &&
            (!executionHostId || !candidate.hostId || candidate.hostId === executionHostId)
        ) ?? null)
      : null
  return {
    terminalNotices: captureWorktreeTerminalNoticeRemoval(state, worktreeId),
    terminalPtyIds: (state.tabsByWorktree[worktreeId] ?? []).flatMap(
      (tab) => state.ptyIdsByTabId[tab.id] ?? []
    ),
    chatDraftKeys: captureWorkspaceChatDraftKeys(state, [
      { workspaceId: worktreeId, executionHostId }
    ]),
    archivedNativeChats:
      worktree && state.agentStatusByPaneKey
        ? captureWorktreeNativeChatsForArchive(
            {
              unifiedTabsByWorktree: state.unifiedTabsByWorktree,
              agentStatusByPaneKey: state.agentStatusByPaneKey
            },
            {
              id: worktree.id,
              repoId: worktree.repoId,
              displayName: worktree.displayName ?? worktree.branch ?? worktree.id,
              branch: worktree.branch ?? '',
              path: worktree.path ?? '',
              hostId: worktree.hostId
            },
            executionHostId
          )
        : []
  }
}

export function persistCapturedArchivedNativeChats(before: WorktreeStateBeforeRemoval): void {
  if (before.archivedNativeChats.length > 0) {
    useArchivedWorktreeChatsStore.getState().upsertEntries(before.archivedNativeChats)
  }
}

export function retireWorktreeDraftOwners(
  before: WorktreeStateBeforeRemoval
): WorktreeStateBeforeRemoval {
  persistCapturedArchivedNativeChats(before)
  deleteWorkspaceChatDraftOwners(before.chatDraftKeys)
  return before
}
