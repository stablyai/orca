import { THREAD_HOME_REQUEST } from '../../../../shared/folder-workspaces/thread-home'
import { translate } from '@/i18n/i18n'
import { getRuntimeEnvironmentRegistration } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import type { AppStoreGet, AppStoreSet } from '../types'
import type { FolderWorkspaceStartupRefusal, RepoSlice } from '../repos/repo-state'
import type { FolderWorkspaceCreateResult } from '#shared/folder-workspaces/folder-workspace-create'
import { assertWorkspaceAttachmentWriteCapability } from '../../runtime/workspace-links/runtime-workspace-attachment-capabilities'
import { WORKTREE_LINKED_WORK_ITEM_CONTEXT_RUNTIME_CAPABILITY } from '../../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import { assertRuntimeEnvironmentCapability } from '../../runtime/rpc/compatibility/runtime-capability-proof'
import { callRememberedRuntimeWrite } from '../../runtime/rpc/calls/remembered-runtime-write'
import { callRuntimeRpc } from '../../runtime/rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '../../runtime/rpc/calls/runtime-rpc-result'
import { CREATED_WORKSPACE_MODEL_REFUSAL } from '#shared/agent-launch/contracts/agent-launch-replay-refusal'
import { folderIdOfSelector } from '#shared/workspace/identity/workspace-scope'
import { jsonObject } from '#shared/json-stream/json-value-property'
import {
  getRuntimeTargetHostId,
  runtimeTargetForOwnerEnvironment
} from '../../runtime/rpc/targets/runtime-client-target'
import { formatFolderWorkspaceCreateError } from '../../lib/workspace/paths/folder-workspace-path-status'
import { adoptFromEndpoint } from '../host-catalog/endpoint-catalog-adoption'
import { holdCreatedSidebarWorkspace } from '@/store/workspaces/sidebar-feed/sidebar-pending-layer'
import { getFolderWorkspaceHostId } from '../../../../shared/folder-workspaces/folder-workspace-host-id'
import { mergeCreatedFolderWorkspace } from './folder-workspace-catalog'
import { selectFolderWorkspaces } from '../workspaces/catalog/workspace-record-fields'
import { selectFolderWorkspaceOnHost } from '@/store/workspaces/catalog/folder-workspace-record-index'

function recoverCreatedFolderRefusal(error: unknown): FolderWorkspaceStartupRefusal {
  if (
    error instanceof RuntimeRpcCallError &&
    error.target?.kind === 'environment' &&
    error.code === 'agent_session_operation_unknown'
  ) {
    const data = jsonObject(error.response.error.data)
    if (
      data?.launchOutcome === CREATED_WORKSPACE_MODEL_REFUSAL &&
      data.effectsApplied === true &&
      typeof data.worktreeId === 'string'
    ) {
      const createdFolderWorkspaceId = folderIdOfSelector(data.worktreeId)
      if (createdFolderWorkspaceId) {
        const mismatch = jsonObject(data.setupTrustMismatch)
        return {
          createdFolderWorkspaceId,
          executionHostId: getRuntimeTargetHostId(error.target),
          ...(typeof mismatch?.scriptContent === 'string' &&
          typeof mismatch.contentHash === 'string'
            ? {
                setupTrustMismatch: {
                  scriptContent: mismatch.scriptContent,
                  contentHash: mismatch.contentHash
                }
              }
            : {}),
          warning: error.message
        }
      }
    }
  }
  throw error
}

export function createFolderWorkspaceCreateAction(
  set: AppStoreSet,
  get: AppStoreGet
): RepoSlice['createFolderWorkspace'] {
  return async (args, options) => {
    const threadHome = args.projectGroupId === THREAD_HOME_REQUEST
    try {
      // Why: a new folder has no row yet, so creation goes to the host the caller picked.
      const target = runtimeTargetForOwnerEnvironment(options.runtimeEnvironmentId)
      const profile = get().activeOrcaProfileId
      const registration = () =>
        target.kind === 'environment'
          ? getRuntimeEnvironmentRegistration(target.environmentId)
          : undefined
      const owner = registration()
      const stale = () =>
        threadHome && (profile !== get().activeOrcaProfileId || owner !== registration())
      await assertWorkspaceAttachmentWriteCapability(target, args)
      if (
        target.kind === 'environment' &&
        (args.linkedTask?.provider === 'jira' || args.linkedTaskSourceContext?.provider === 'jira')
      ) {
        await assertRuntimeEnvironmentCapability(
          target.environmentId,
          WORKTREE_LINKED_WORK_ITEM_CONTEXT_RUNTIME_CAPABILITY,
          'Update the remote runtime to link Jira'
        )
      }
      if (stale()) {
        return null
      }
      const result =
        target.kind === 'local'
          ? await window.api.folderWorkspaces.create(args)
          : threadHome
            ? await callRememberedRuntimeWrite<FolderWorkspaceCreateResult>(
                target,
                'folderWorkspace.create',
                args,
                { timeoutMs: 120_000 }
              ).catch(recoverCreatedFolderRefusal)
            : await callRuntimeRpc(target, 'folderWorkspace.create', args, {
                timeoutMs: args.agentLaunchMode === 'structured' ? 120_000 : 15_000,
                ...(args.agentLaunchMode === 'structured'
                  ? { signal: options.signal ?? new AbortController().signal }
                  : {})
              }).catch(recoverCreatedFolderRefusal)
      if (stale()) {
        return null
      }
      if ('createdFolderWorkspaceId' in result) {
        await get().fetchFolderWorkspaces({ runtimeEnvironmentId: options.runtimeEnvironmentId })
        const row = selectFolderWorkspaceOnHost(
          get(),
          result.createdFolderWorkspaceId,
          result.executionHostId
        )
        if (row && !threadHome) {
          holdCreatedSidebarWorkspace({ folderWorkspace: row })
        }
        return result
      }
      const workspace = result.folderWorkspace
      const { projectGroups } = get()
      const ownedWorkspace = adoptFromEndpoint(target, {
        kind: 'folderWorkspace',
        row: workspace,
        resolveOwnHostId: (row) => getFolderWorkspaceHostId(row, projectGroups)
      })
      set((s) => ({
        folderWorkspaces: mergeCreatedFolderWorkspace(
          ownedWorkspace,
          selectFolderWorkspaces(s),
          s.projectGroups
        ),
        folderWorkspacePathStatuses: {}
      }))
      if (!threadHome) {
        holdCreatedSidebarWorkspace({ folderWorkspace: ownedWorkspace })
      }
      return { ...result, folderWorkspace: ownedWorkspace }
    } catch (err) {
      console.error('Failed to create folder workspace:', err)
      const { title, description } = formatFolderWorkspaceCreateError(err)
      // Hosts too old for these threads look the request up as an ordinary project group.
      if (threadHome && description === 'folder_workspace_project_group_not_found') {
        throw new Error(
          translate(
            'threads.host',
            'Threads without a project are unavailable on this host. Start in an open workspace instead.'
          )
        )
      }
      throw new Error(`${title}. ${description}`)
    }
  }
}
