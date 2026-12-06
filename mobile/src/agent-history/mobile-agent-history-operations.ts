import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../transport/rpc/rpc-operation-result-reader'
import { connectionHostStatusRead } from '../query/host-status-query'
import {
  agentHistoryBookmarksSchema,
  agentHistoryHostStatusSchema,
  agentHistoryProjectSetupsSchema,
  agentHistorySessionScanSchema,
  aiVaultSessionHandoffPromptSchema,
  resumeMetadataListSchema,
  resumeRepoListSchema
} from './agent-history-reply-schema'

// History capability/scan reads run on open; resume workspace metadata waits for explicit user intent.

// Keep status capability family separate from Tasks hydration: both raise host message via same reader, but fail different screen/barrier states.
const agentHistoryHostStatus = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'status.agent-history',
    method: 'status.get',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('host-status', agentHistoryHostStatusSchema)
  })
)

// The screen's aiVault capability is fixed for the desktop process's life, so the connection's status answers it.
export const agentHistoryCapabilityRead = connectionHostStatusRead(agentHistoryHostStatus)

// Live: resume quotes for the desktop's Windows shell setting, which can change while connected.
export const agentHistoryHostStatusRead = connectionHostStatusRead(agentHistoryHostStatus, 'live')

// Best-effort: a host that can't list setups leaves Project scoped to the active repo.
export const agentHistoryProjectSetupsRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'projectHostSetup.agent-history-project-scope-or-skip',
    method: 'projectHostSetup.list',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('agent-history-project-setups', agentHistoryProjectSetupsSchema)
  })
)

export const agentHistorySessionScan = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'aiVault.session-scan',
    method: 'aiVault.listSessions',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('agent-sessions', agentHistorySessionScanSchema)
  })
)

// repo.list refusal fails resume sheet. Keep member read at caller: null must throw raw TypeError there, outside refusal fallback that rethrows plain Error.
export const resumeRepoListRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'repo.resume-metadata',
    method: 'repo.list',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('resume-repos', resumeRepoListSchema)
  })
)

// Other metadata is best-effort: skip refusal and keep optional member read at caller so null still degrades to empty.

export const resumeFolderWorkspaceListRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'folderWorkspace.resume-metadata-or-skip',
    method: 'folderWorkspace.list',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('resume-folder-workspaces', resumeMetadataListSchema)
  })
)

export const resumeProjectGroupListRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'projectGroup.resume-metadata-or-skip',
    method: 'projectGroup.list',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('resume-project-groups', resumeMetadataListSchema)
  })
)

export const resumeWorktreeListRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'worktree.resume-metadata-or-skip',
    method: 'worktree.ps',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('resume-worktrees', resumeMetadataListSchema)
  })
)

// The host builds the hand-off prompt (and saves a database row first); a refusal fails the hand-off.
export const aiVaultSessionHandoffPromptRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'aiVault.session-handoff-prompt',
    method: 'aiVault.prepareSessionHandoffPrompt',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('session-handoff-prompt', aiVaultSessionHandoffPromptSchema)
  })
)

// Bookmarks live on the paired desktop; a desktop without the method refuses, which hides bookmarking.
export const agentHistoryBookmarksRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'ui.agent-history-bookmarks',
    method: 'ui.getAiVaultBookmarks',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('agent-history-bookmarks', agentHistoryBookmarksSchema)
  })
)

export const agentHistoryBookmarkMutation = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'ui.agent-history-bookmark-mutation',
    method: 'ui.mutateAiVaultBookmarks',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('agent-history-bookmarks', agentHistoryBookmarksSchema)
  })
)
