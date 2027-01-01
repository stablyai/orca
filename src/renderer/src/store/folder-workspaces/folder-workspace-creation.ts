import { THREAD_HOME_REQUEST } from '../../../../shared/folder-workspaces/thread-home'
import { outcomeUnknownText } from '@/runtime/errors/ipc-error'
import { translate } from '@/i18n/i18n'
import { getRuntimeEnvironmentRegistration } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import type { AppStoreGet, AppStoreSet } from '../types'
import type { RepoSlice } from '../repos/repo-state'
import { assertWorkspaceAttachmentWriteCapability } from '../../runtime/workspace-links/runtime-workspace-attachment-capabilities'
import { WORKTREE_LINKED_WORK_ITEM_CONTEXT_RUNTIME_CAPABILITY } from '../../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import { assertRuntimeEnvironmentCapability } from '../../runtime/rpc/compatibility/runtime-capability-proof'
import { callRememberedRuntimeWrite } from '../../runtime/rpc/calls/remembered-runtime-write'
import { callRuntimeRpc } from '../../runtime/rpc/calls/runtime-rpc-call'
import { runtimeTargetForOwnerEnvironment } from '../../runtime/rpc/targets/runtime-client-target'
import { formatFolderWorkspaceCreateError } from '../../lib/workspace/paths/folder-workspace-path-status'
import { adoptFromEndpoint } from '../host-catalog/endpoint-catalog-adoption'
import { holdCreatedSidebarWorkspace } from '@/store/workspaces/sidebar-feed/sidebar-pending-layer'
import {
  createLocalFolderWorkspaceHostResolver,
  mergeCreatedFolderWorkspace
} from './folder-workspace-catalog'
import { selectFolderWorkspaces } from '../workspaces/catalog/workspace-record-fields'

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
            ? await callRememberedRuntimeWrite(target, 'folderWorkspace.create', args, {
                timeoutMs: 120_000
              })
            : await callRuntimeRpc(target, 'folderWorkspace.create', args, {
                timeoutMs: args.agentLaunchMode === 'structured' ? 120_000 : 15_000,
                ...(args.agentLaunchMode === 'structured'
                  ? { signal: options.signal ?? new AbortController().signal }
                  : {})
              })
      if (stale()) {
        return null
      }
      const workspace = result.folderWorkspace
      const { projectGroups } = get()
      const ownedWorkspace = adoptFromEndpoint(target, {
        kind: 'folderWorkspace',
        row: workspace,
        resolveOwnHostId: createLocalFolderWorkspaceHostResolver(projectGroups)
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
      // Older hosts refuse a start folder before creating anything.
      if (
        threadHome &&
        (description === 'invalid_thread_home_request' ||
          (args.folderPath && description === 'folder_workspace_project_group_not_found'))
      ) {
        throw new Error(
          translate('standaloneTerminal.olderHost', 'Update Orca on this host, then try again.')
        )
      }
      // Hosts too old for these threads look the request up as an ordinary project group.
      if (threadHome && description === 'folder_workspace_project_group_not_found') {
        throw new Error(
          translate(
            'threads.host',
            'Threads without a project are unavailable on this host. Start in an open workspace instead.'
          )
        )
      }
      throw new Error(
        description === outcomeUnknownText() ? description : `${title}. ${description}`
      )
    }
  }
}
