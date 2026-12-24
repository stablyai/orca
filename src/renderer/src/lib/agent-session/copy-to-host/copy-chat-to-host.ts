import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { hostCapabilitiesFrom } from '@/lib/agent-session/launch/routing/agent-launch-route-input'
import { buildComposerHosts } from '@/lib/workspace/creation/new-workspace-composer-hosts'
import { getTranslatedExecutionHostLabel } from '@/runtime/hosts/display/execution-host-label'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import type { AppState } from '@/store/types'
import { AI_VAULT_CONVERSATION_TRANSFER_CAPABILITY } from '#shared/ai-vault/contracts/ai-vault-runtime-capabilities'
import type { ConversationTransferAgent } from '#shared/ai-vault/contracts/ai-vault-conversation-transfer'
import { hostSupportsCliConversationResume } from '#shared/agent-session/view/structured-agent-cli-conversation-adoption'
import {
  getRepoExecutionHostIdOrDefault,
  getWorktreeExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'

export type CopyChatToHostRequest = {
  sessionId: string
  agent: ConversationTransferAgent
  worktreeId: string
  sourceHostId: ExecutionHostId
  targetHostId: ExecutionHostId
}

type CopyChatHost = {
  id: ExecutionHostId
  label: string
  problem: 'offline' | 'outdated' | null
}

function hostProblem(hostId: ExecutionHostId, agent: ConversationTransferAgent) {
  // This build serves the local host, so it always supports the copy.
  if (hostId === LOCAL_EXECUTION_HOST_ID) {
    return null
  }
  const capabilities = hostCapabilitiesFrom(readRuntimeStatuses(), hostId)
  return capabilities?.includes(AI_VAULT_CONVERSATION_TRANSFER_CAPABILITY) &&
    hostSupportsCliConversationResume(agent, capabilities)
    ? null
    : ('outdated' as const)
}

/** Every machine but the chat's own. SSH relay targets run no chats, so they are left out. */
export function listCopyChatHosts(
  state: AppState,
  sourceHostId: ExecutionHostId,
  agent: ConversationTransferAgent
): { sourceOutdated: boolean; hosts: CopyChatHost[] } {
  const hosts = buildComposerHosts(state, readRuntimeStatuses())
    .filter((host) => host.kind !== 'ssh' && !host.mergedIntoHostId && host.id !== sourceHostId)
    .map((host) => ({
      id: host.id,
      label: host.kind === 'local' ? getTranslatedExecutionHostLabel(host.id) : host.label,
      problem:
        host.health === 'local' || host.health === 'available'
          ? hostProblem(host.id, agent)
          : ('offline' as const)
    }))
  return { sourceOutdated: hostProblem(sourceHostId, agent) !== null, hosts }
}

export function listHostWorkspaces(state: AppState, hostId: ExecutionHostId) {
  const worktrees = Object.values(selectWorktreesByRepo(state))
    .flat()
    .filter((worktree) => {
      const repo = state.repos.find((candidate) => candidate.id === worktree.repoId)
      return getWorktreeExecutionHostId(worktree, repo) === hostId
    })
    .map((worktree) => ({ id: worktree.id, name: worktree.displayName, path: worktree.path }))
  const folders = selectFolderWorkspaces(state)
    .filter((folder) => getRepoExecutionHostIdOrDefault(folder, LOCAL_EXECUTION_HOST_ID) === hostId)
    .map((folder) => ({
      id: folderWorkspaceKey(folder.id),
      name: folder.name,
      path: folder.folderPath
    }))
  return [...worktrees, ...folders]
}

/** Copies the chat's saved conversation and returns the copy's new conversation id. */
export async function copyChatToHost(
  request: CopyChatToHostRequest,
  targetWorktreeId: string,
  onProgress: (fraction: number) => void
): Promise<string> {
  const source = structuredAgentSessionTargetForHost(request.sourceHostId)
  const target = structuredAgentSessionTargetForHost(request.targetHostId)
  if (!source || !target) {
    throw new Error('Host unavailable.')
  }
  const exported = await callRuntimeRpc(source, 'aiVault.exportConversation', {
    sessionId: request.sessionId
  })
  const { uploadId } = await callRuntimeRpc(target, 'aiVault.beginConversationImport', {
    worktree: toRuntimeWorktreeSelector(targetWorktreeId),
    agent: exported.agent,
    providerSessionId: exported.providerSessionId,
    files: exported.files
  })
  try {
    const total = exported.files.reduce((sum, file) => sum + file.size, 0)
    let sent = 0
    for (const [file, { size }] of exported.files.entries()) {
      for (let offset = 0; offset < size;) {
        const { bytesBase64 } = await callRuntimeRpc(source, 'aiVault.readConversationExport', {
          exportId: exported.exportId,
          file,
          offset
        })
        const length = atob(bytesBase64).length
        if (length === 0) {
          throw new Error('The conversation changed while it was being copied.')
        }
        await callRuntimeRpc(target, 'aiVault.appendConversationImport', {
          uploadId,
          file,
          offset,
          bytesBase64
        })
        offset += length
        sent += length
        onProgress(sent / total)
      }
    }
    const committed = await callRuntimeRpc(target, 'aiVault.commitConversationImport', { uploadId })
    return committed.sessionId
  } catch (error) {
    // A lost connection leaves the staging folder to the host's idle expiry.
    await callRuntimeRpc(target, 'aiVault.cancelConversationImport', { uploadId }).catch(() => {})
    throw error
  }
}
