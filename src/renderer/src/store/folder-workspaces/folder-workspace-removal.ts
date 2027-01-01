import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { showLazyDeleteWorktreeFailureToast } from '@/components/sidebar/workspace-actions/deletion/load-delete-worktree-failure-toast'
import { selectFolderWorkspaces } from '../workspaces/catalog/workspace-record-fields'
import { removeWorkspaceUnreadState } from '../slices/workspace-attention/workspace-unread-removal'
import { retireWorkspaceActivityStamps } from '../slices/worktrees/session/workspace-activity-stamps'
import type { AppState, AppStoreGet, AppStoreSet } from '../types'
import type { FolderWorkspaceDeleteOptions } from '../repos/repo-state'
import type { FolderWorkspaceMutationBodies } from './folder-workspace-mutations'
import { forgetRemovedWorkspaceContent } from '../slices/worktrees/teardown/removed-workspace-kept-content'
import {
  flushPurgedWorkspaceEdits,
  holdConfirmedDiscards,
  noticeRemovedUnsavedFiles
} from '../slices/worktrees/teardown/removed-workspace-unsaved-files'
import { worktreePurgeClosedFileIds } from '../slices/worktrees/teardown/purge/worktree-purge-closed-files'
import { launchDraftSource } from '@/store/native-chat/drafts/native-chat-launch-draft-source'
import * as chatDrafts from '../slices/worktrees/teardown/removed-worktree-chat-drafts'
import { callRuntimeRpc } from '../../runtime/rpc/calls/runtime-rpc-call'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { FolderWorkspaceDeleteResult } from '#shared/rpc-contract/projects/project-rpc-results'
import { projectGroupHookOwner } from '#shared/workspace-setup/hooks/workspace-hook-owner'
import { resolveHookCommandSourcePolicy } from '#shared/workspace-setup/hooks/hook-command-source-policy'
import { runtimeEnvironmentCapabilityProof } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import {
  FOLDER_WORKSPACE_UNIQUE_ID_MUTATION_RUNTIME_CAPABILITY,
  PROJECT_GROUP_FOLDER_ARCHIVE_RUNTIME_CAPABILITY
} from '#shared/remote-runtime/protocol/worktree-runtime-capabilities'
import {
  ARCHIVE_HOOK_CHANGED_REMOVAL_ERROR,
  ARCHIVE_HOOK_UNCONFIRMED_STOP_ERROR,
  ARCHIVE_HOOK_UNREADABLE_REMOVAL_ERROR,
  worktreeRemovalReplyTimeoutMs,
  isArchiveHookRemovalError
} from '#shared/worktree/removal/archive-hook-removal-gate'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { resolveFolderSetupSupported } from '@/lib/workspace/creation/setup/folder-setup-support'
import { ensureHooksApproved } from '@/runtime/repo-hooks/ensure-hooks-confirmed'
import {
  refuseUnreadableArchiveOnce,
  rememberHostUnreadableRefusal
} from '@/runtime/repo-hooks/unreadable-archive-refusal'
import { checkRuntimeGroupHooks } from '@/runtime/repo-hooks/runtime-hooks-client'
import type { HookTrustApproval } from '@/runtime/repo-hooks/hook-script-confirmation'
import {
  approvedArchiveHashFor,
  hasEffectiveLocalArchiveScript,
  warnIfArchiveHookDidNotRun,
  type ArchiveHookWarningInput
} from '../slices/worktrees/teardown/archive-hook-warning-toast'
import {
  findFolderWorkspaceOwner,
  getExecutionHostIdForFolderWorkspace
} from '@/lib/workspace/ownership/folder-workspace-runtime-owner'
import { folderWorkspaceOwnerTarget } from './folder-workspace-routing'
import { getFolderWorkspaceHostId } from '#shared/folder-workspaces/folder-workspace-host-id'
import { wslMovedFolderChatSession } from '../repos/wsl-moved-folder-chats'
import { errorMessage } from '#shared/errors/error-message'
import { forgetNativeChatCliForkOriginsForWorktree } from '@/lib/agent-session/resume/cli-fork/native-chat-cli-fork-origins'

export function createFolderWorkspaceDeleteAction(
  set: AppStoreSet,
  get: AppStoreGet
): FolderWorkspaceMutationBodies['deleteFolderWorkspace'] {
  return async (callState, folderWorkspaceId, options) => {
    const state = callState
    const executionHostId = options?.executionHostId
    if (!findFolderWorkspaceOwner(state, folderWorkspaceId, executionHostId)) {
      return false
    }
    const ownerHostId = getExecutionHostIdForFolderWorkspace(
      state,
      folderWorkspaceId,
      executionHostId
    )
    const target = folderWorkspaceOwnerTarget(state, folderWorkspaceId, executionHostId)
    if (!target) {
      return false
    }
    const workspaceKey = folderWorkspaceKey(folderWorkspaceId)
    // Why before the host call: its announcement can start a refresh that drops these tabs.
    const chatDraftKeys = chatDrafts.captureWorkspaceChatDraftKeys(state, [
      { workspaceId: workspaceKey, executionHostId: ownerHostId }
    ])
    const releaseDiscards = holdConfirmedDiscards(options?.confirmedDiscards)
    try {
      // Why no Archive prompt for a bot: its host RPC owns the removal and runs no Archive script.
      const removalOutcome = options?.remove
        ? { deleted: await options.remove() }
        : await deleteFolderWorkspaceOnOwner(
            state,
            get,
            target,
            folderWorkspaceId,
            ownerHostId,
            options
          )
      if (!removalOutcome.deleted) {
        return false
      }
      set((s) => ({
        ...removeWorkspaceUnreadState(s, [{ id: workspaceKey, hostId: ownerHostId }]),
        ...retireWorkspaceActivityStamps(s, [{ id: workspaceKey, hostId: ownerHostId }]),
        folderWorkspaces: selectFolderWorkspaces(s).filter(
          (workspace) =>
            workspace.id !== folderWorkspaceId ||
            getFolderWorkspaceHostId(workspace, s.projectGroups) !== ownerHostId
        ),
        folderWorkspacePathStatuses: {}
      }))
      forgetRemovedWorkspaceContent(target.kind === 'environment' ? target.environmentId : null, [
        workspaceKey
      ])
      const origin = target.kind === 'local' ? 'local' : `runtime:${target.environmentId}`
      chatDrafts.deleteWorkspaceChatDraftOwners(
        chatDraftKeys,
        (owner, scope) =>
          owner.workspaceId === workspaceKey && launchDraftSource(scope)?.origin === origin
      )
      if (!selectFolderWorkspaces(get()).some((workspace) => workspace.id === folderWorkspaceId)) {
        // Folder/worktree browser registry keys coincide; retire Chromium guests before renderer cleanup.
        await Promise.resolve(get().shutdownWorktreeBrowsers(workspaceKey))
        // Why here too: a server-hosted folder's local pages use this desktop's profile, which the server can't reach.
        void get().deleteManagedBrowserSessionProfile({ kind: 'worktree', id: workspaceKey })
        const keptChats =
          ownerHostId === LOCAL_EXECUTION_HOST_ID
            ? null
            : wslMovedFolderChatSession(get(), workspaceKey)
        if (options?.confirmedDiscards) {
          const purged = [{ id: workspaceKey, hostId: ownerHostId }]
          flushPurgedWorkspaceEdits(get(), purged)
          noticeRemovedUnsavedFiles(
            get(),
            worktreePurgeClosedFileIds(get(), purged),
            options.confirmedDiscards
          )
        }
        get().purgeWorktreeTerminalState([workspaceKey])
        if (keptChats) {
          const keys = [workspaceKey]
          get().hydrateTabsSession(keptChats, {
            replaceWorkspaceKeys: keys,
            wslMovedChatWorkspaceKeys: keys
          })
        }
        forgetNativeChatCliForkOriginsForWorktree(workspaceKey)
        chatDrafts.deleteWorkspaceChatDrafts(chatDraftKeys, {
          preserveUnsentChatDrafts: options?.threadDelete?.preserveUnsentChatDrafts
        })
      }
      if (removalOutcome.archiveWarning) {
        const warning = removalOutcome.archiveWarning
        if (removalOutcome.deferredUnsupportedSharedCheck) {
          const { hostId, groupId } = removalOutcome.deferredUnsupportedSharedCheck
          void checkUnsupportedHostSharedArchiveScript(hostId, groupId).then((hasSharedScript) => {
            if (hasSharedScript) {
              warnIfArchiveHookDidNotRun({
                ...warning,
                archiveApproval: { ...warning.archiveApproval, hasSharedScript: true }
              })
            }
          })
        } else {
          warnIfArchiveHookDidNotRun(warning)
        }
      }
      return true
    } catch (err) {
      console.error('Failed to delete folder workspace:', err)
      const error = readIpcErrorDetail(err) ?? errorMessage(err)
      if (
        [
          ARCHIVE_HOOK_CHANGED_REMOVAL_ERROR,
          ARCHIVE_HOOK_UNCONFIRMED_STOP_ERROR,
          ARCHIVE_HOOK_UNREADABLE_REMOVAL_ERROR
        ].some((refusal) => error === readIpcErrorDetail(new Error(refusal)))
      ) {
        toast.error(
          translate(
            'auto.components.sidebar.delete.worktree.flow.ae57cbf6e4',
            'Failed to delete workspace'
          ),
          { description: error }
        )
      }
      if (!options?.remove && isArchiveHookRemovalError(error)) {
        await showLazyDeleteWorktreeFailureToast({
          error,
          canForceDelete: false,
          forceDeleteReason: null,
          canWaiveArchiveHook: true,
          onViewChanges: () => {
            get().setActiveWorktree(workspaceKey)
          },
          onForceDelete: () => {},
          onDeleteAnyway: async () => {
            const { deleteFolderWorkspaceUnlessUnsaved } =
              await import('@/components/sidebar/workspace-actions/deletion/folder-workspace-delete')
            await deleteFolderWorkspaceUnlessUnsaved(get, folderWorkspaceId, ownerHostId, {
              allowFailedArchiveHook: true
            })
          },
          worktreeId: workspaceKey,
          executionHostId: ownerHostId,
          worktreeName:
            selectFolderWorkspaces(state).find(
              (workspace) =>
                workspace.id === folderWorkspaceId &&
                getFolderWorkspaceHostId(workspace, state.projectGroups) === ownerHostId
            )?.name ?? folderWorkspaceId
        })
      }
      return false
    } finally {
      releaseDiscards()
    }
  }
}

const inFlightUnsupportedSharedArchiveChecks = new Map<string, Promise<boolean>>()

function checkUnsupportedHostSharedArchiveScript(
  hostId: ExecutionHostId,
  groupId: string
): Promise<boolean> {
  const key = `${hostId}:${groupId}`
  const existing = inFlightUnsupportedSharedArchiveChecks.get(key)
  if (existing) {
    return existing
  }
  const probe = checkRuntimeGroupHooks(hostId, groupId, { background: true })
    .then((checked) => Boolean(checked?.hooks?.scripts.archive?.trim()))
    .catch(() => false)
    .finally(() => {
      if (inFlightUnsupportedSharedArchiveChecks.get(key) === probe) {
        inFlightUnsupportedSharedArchiveChecks.delete(key)
      }
    })
  inFlightUnsupportedSharedArchiveChecks.set(key, probe)
  return probe
}

type FolderWorkspaceOwnerRemovalOutcome = {
  deleted: boolean
  archiveWarning?: ArchiveHookWarningInput
  deferredUnsupportedSharedCheck?: { hostId: ExecutionHostId; groupId: string }
}

function refuseUnreadableFolder(
  approval: HookTrustApproval,
  refusalKey: string,
  startedAt: number,
  options?: FolderWorkspaceDeleteOptions
): void {
  if (approval.unreadable && !options?.automatic && !options?.allowFailedArchiveHook) {
    refuseUnreadableArchiveOnce(refusalKey, startedAt)
  }
}

/** Ordinary folder delete: ask about the group's Archive script when it has one, then remove on the owner host. */
async function deleteFolderWorkspaceOnOwner(
  state: AppState,
  get: AppStoreGet,
  target: NonNullable<ReturnType<typeof folderWorkspaceOwnerTarget>>,
  folderWorkspaceId: string,
  ownerHostId: ExecutionHostId,
  options: FolderWorkspaceDeleteOptions | undefined
): Promise<FolderWorkspaceOwnerRemovalOutcome> {
  const startedAt = performance.now()
  const workspace = findFolderWorkspaceOwner(state, folderWorkspaceId, ownerHostId)
  const group =
    workspace &&
    state.projectGroups.find(
      (entry) =>
        entry.id === workspace.projectGroupId && getRepoExecutionHostId(entry) === ownerHostId
    )
  const owner = group && projectGroupHookOwner(group)
  const supported = Boolean(
    owner &&
    (await resolveFolderSetupSupported(owner, PROJECT_GROUP_FOLDER_ARCHIVE_RUNTIME_CAPABILITY))
  )
  const archiveApproval: HookTrustApproval = supported
    ? await ensureHooksApproved(get, owner!.id, 'archive', ownerHostId)
    : { decision: 'skip' }
  // Folders of one group share its orca.yaml, so a group delete is refused once per file.
  const fileId = options?.deletingGroupId ? owner?.id : folderWorkspaceId
  const refusalKey = `${ownerHostId}|${fileId}`
  refuseUnreadableFolder(archiveApproval, refusalKey, startedAt, options)
  const runHooks = supported && archiveApproval.decision === 'run'
  const thread = options?.threadDelete
  const proof =
    thread && target.kind === 'environment'
      ? await runtimeEnvironmentCapabilityProof(
          target.environmentId,
          FOLDER_WORKSPACE_UNIQUE_ID_MUTATION_RUNTIME_CAPABILITY,
          undefined,
          { wake: true }
        )
      : null
  if (
    thread &&
    ((proof && (!proof.supported || (await thread.blocked()))) || !thread.stillValid())
  ) {
    return { deleted: false }
  }
  const request = {
    folderWorkspaceId,
    ...(thread ? { requireUniqueId: true as const } : {}),
    ...(options?.deletingGroupId ? { deletingGroupId: options.deletingGroupId } : {}),
    ...(supported
      ? {
          runHooks,
          approvedArchiveHash: approvedArchiveHashFor(archiveApproval),
          ...(options?.allowFailedArchiveHook ? { allowFailedArchiveHook: true } : {})
        }
      : {})
  }
  const hasLocalArchiveScript = hasEffectiveLocalArchiveScript(owner?.hookSettings)
  const markDeleting = () =>
    get().markWorktreesDeleting([
      { id: folderWorkspaceKey(folderWorkspaceId), hostId: ownerHostId }
    ])
  if (thread && target.kind === 'local') {
    markDeleting()
  }
  const rawReply = await (
    target.kind === 'local'
      ? window.api.folderWorkspaces.delete(request)
      : callRuntimeRpc(target, 'folderWorkspace.delete', request, {
          ...(proof && thread
            ? {
                expectedEnvironmentRuntimeId: proof.runtimeId,
                expectedEnvironmentPairingRevision: proof.pairingRevision,
                beforeSend: () => {
                  if (!thread.stillValid()) {
                    throw new Error('Thread deletion target changed')
                  }
                  markDeleting()
                }
              }
            : {}),
          timeoutMs: supported ? worktreeRemovalReplyTimeoutMs(runHooks) : 15_000
        })
  ).catch((error: unknown) => {
    rememberHostUnreadableRefusal(refusalKey, error)
    throw error
  })
  const reply: FolderWorkspaceDeleteResult =
    typeof rawReply === 'boolean' ? { deleted: rawReply } : rawReply
  const needsDeferredUnsupportedSharedCheck =
    reply.deleted &&
    !supported &&
    Boolean(owner && group) &&
    !hasLocalArchiveScript &&
    resolveHookCommandSourcePolicy(owner?.hookSettings?.commandSourcePolicy, {
      hasLocalScript: false
    }) !== 'local-only'
  return {
    deleted: reply.deleted,
    ...(owner
      ? {
          archiveWarning: {
            forgetLocalOnly: false,
            archiveApproval,
            removalResult: reply,
            hasLocalArchiveScript,
            hostUnsupported: !supported
          },
          ...(needsDeferredUnsupportedSharedCheck && group
            ? { deferredUnsupportedSharedCheck: { hostId: ownerHostId, groupId: group.id } }
            : {})
        }
      : {})
  }
}
