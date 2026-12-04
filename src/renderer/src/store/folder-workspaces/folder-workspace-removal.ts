import { selectFolderWorkspaces } from '../workspaces/catalog/workspace-record-fields'
import { removeWorkspaceUnreadState } from '../slices/workspace-attention/workspace-unread-removal'
import { retireWorkspaceActivityStamps } from '../slices/worktrees/session/workspace-activity-stamps'
import type { StateCreator } from 'zustand'
import type { AppState } from '../types'
import type { FolderWorkspaceDeleteOptions, RepoSlice } from '../repos/repo-state'
import { launchDraftSource } from '@/components/native-chat/drafts/native-chat-launch-draft-source'
import * as chatDrafts from '../slices/worktrees/teardown/removed-worktree-chat-drafts'
import { callRuntimeRpc } from '../../runtime/rpc/calls/runtime-rpc-call'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { projectGroupHookOwner } from '../../../../shared/workspace-setup/hooks/workspace-hook-owner'
import { resolveHookCommandSourcePolicy } from '../../../../shared/workspace-setup/hooks/hook-command-source-policy'
import { PROJECT_GROUP_FOLDER_ARCHIVE_RUNTIME_CAPABILITY } from '../../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import {
  worktreeRemovalReplyTimeoutMs,
  isArchiveHookRemovalError,
  type ArchiveHookOverride,
  type ArchiveHookSkipped
} from '../../../../shared/worktree/removal/archive-hook-removal-gate'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { resolveFolderSetupSupported } from '@/lib/workspace/creation/setup/folder-setup-support'
import { ensureHooksApproved } from '@/runtime/repo-hooks/ensure-hooks-confirmed'
import { checkRuntimeGroupHooks } from '@/runtime/repo-hooks/runtime-hooks-client'
import type { HookTrustApproval } from '@/runtime/repo-hooks/hook-script-confirmation'
import {
  hasEffectiveLocalArchiveScript,
  warnIfArchiveHookDidNotRun
} from '../slices/worktrees/teardown/archive-hook-warning-toast'
import {
  findFolderWorkspaceOwner,
  getExecutionHostIdForFolderWorkspace
} from '@/lib/workspace/ownership/folder-workspace-runtime-owner'
import { folderWorkspaceOwnerTarget } from './folder-workspace-routing'
import { getFolderWorkspaceHostId } from '../../../../shared/folder-workspaces/folder-workspace-host-id'
import { forgetNativeChatCliForkOriginsForWorktree } from '@/lib/agent-session/resume/cli-fork/native-chat-cli-fork-origins'

export function createFolderWorkspaceDeleteAction(
  set: Parameters<StateCreator<AppState>>[0],
  get: Parameters<StateCreator<AppState>>[1]
): RepoSlice['deleteFolderWorkspace'] {
  return async (folderWorkspaceId, options) => {
    const state = get()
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
        get().purgeWorktreeTerminalState([workspaceKey])
        forgetNativeChatCliForkOriginsForWorktree(workspaceKey)
        chatDrafts.deleteWorkspaceChatDrafts(chatDraftKeys)
      }
      if (removalOutcome.archiveWarning) {
        if (removalOutcome.deferredUnsupportedSharedCheck) {
          const { hostId, groupId } = removalOutcome.deferredUnsupportedSharedCheck
          const warning = removalOutcome.archiveWarning
          void checkUnsupportedHostSharedArchiveScript(hostId, groupId).then((hasSharedScript) => {
            if (hasSharedScript) {
              warnIfArchiveHookDidNotRun({
                ...warning,
                archiveApproval: { ...warning.archiveApproval, hasSharedScript: true }
              })
            }
          })
        } else {
          warnIfArchiveHookDidNotRun(removalOutcome.archiveWarning)
        }
      }
      return true
    } catch (err) {
      console.error('Failed to delete folder workspace:', err)
      const error = readIpcErrorDetail(err) ?? (err instanceof Error ? err.message : String(err))
      if (!options?.remove && isArchiveHookRemovalError(error)) {
        const { showDeleteWorktreeFailureToast } =
          await import('@/components/sidebar/workspace-actions/deletion/delete-worktree-failure-toast')
        showDeleteWorktreeFailureToast({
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
  archiveWarning?: {
    forgetLocalOnly: false
    archiveApproval: HookTrustApproval
    removalResult: {
      archiveHookOverride?: ArchiveHookOverride
      archiveHookSkipped?: ArchiveHookSkipped
    }
    hasLocalArchiveScript: boolean
    hostUnsupported: boolean
  }
  deferredUnsupportedSharedCheck?: {
    hostId: ExecutionHostId
    groupId: string
  }
}

/** Ordinary folder delete: ask about the group's Archive script when it has one, then remove on the owner host. */
async function deleteFolderWorkspaceOnOwner(
  state: AppState,
  get: Parameters<StateCreator<AppState>>[1],
  target: NonNullable<ReturnType<typeof folderWorkspaceOwnerTarget>>,
  folderWorkspaceId: string,
  ownerHostId: ExecutionHostId,
  options: FolderWorkspaceDeleteOptions | undefined
): Promise<FolderWorkspaceOwnerRemovalOutcome> {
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
  const runHooks = supported && archiveApproval.decision === 'run'
  const request = {
    folderWorkspaceId,
    ...(supported
      ? {
          runHooks,
          ...(options?.allowFailedArchiveHook ? { allowFailedArchiveHook: true } : {})
        }
      : {})
  }
  const hasLocalArchiveScript = hasEffectiveLocalArchiveScript(owner?.hookSettings)
  let reply: {
    deleted: boolean
    archiveHookOverride?: ArchiveHookOverride
    archiveHookSkipped?: ArchiveHookSkipped
  }
  if (target.kind === 'local') {
    const rawReply = await window.api.folderWorkspaces.delete(request)
    reply = typeof rawReply === 'boolean' ? { deleted: rawReply } : rawReply
  } else {
    reply = await callRuntimeRpc<{
      deleted: boolean
      archiveHookOverride?: ArchiveHookOverride
      archiveHookSkipped?: ArchiveHookSkipped
    }>(target, 'folderWorkspace.delete', request, {
      timeoutMs: supported ? worktreeRemovalReplyTimeoutMs(runHooks) : 15_000
    })
  }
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
            removalResult: {
              ...(reply.archiveHookOverride
                ? { archiveHookOverride: reply.archiveHookOverride }
                : {}),
              ...(reply.archiveHookSkipped ? { archiveHookSkipped: reply.archiveHookSkipped } : {})
            },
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
