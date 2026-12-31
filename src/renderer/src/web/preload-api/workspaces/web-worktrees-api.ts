import { parseExecutionHostId } from '#shared/execution-host/execution-host'
import type { WorkspaceChatStopReceipt } from '#shared/workspace/lifecycle/workspace-sleep'
import { WORKTREE_SLEEP_HOST_GONE_RUNTIME_CAPABILITY } from '#shared/remote-runtime/protocol/worktree-runtime-capabilities'
import { unwrapRuntimeRpcResult } from '../../../runtime/rpc/calls/runtime-rpc-result'
import { pickApprovedSetupHashes } from '../../../../../shared/worktree/creation/approved-setup-hashes'
import { ORCA_SIDEBAR_INPUTS_IS_MAIN } from '../../../../../shared/sidebar-list/feed/sidebar-inputs-switch'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import {
  REVIEW_START_POINT_REPLY_TIMEOUT_MS,
  WORKTREE_CREATE_TIMEOUT_MS
} from '#shared/worktree/creation/worktree-create-timeout'
import type { WorkspaceAttachment } from '../../../../../shared/worktree/types'
import type { WorkspaceAttachmentMutation } from '../../../../../shared/workspace-attachments/workspace-attachment-mutation'
import { getLegacyWorkspaceReviewSelectionUpdates } from '../../../../../shared/workspace-attachments/workspace-attachment-legacy'
import {
  WORKTREE_LINKED_ITEMS_RUNTIME_CAPABILITY,
  WORKTREE_LINKED_ITEMS_DELTA_RUNTIME_CAPABILITY
} from '../../../../../shared/workspace-attachments/workspace-attachment-capabilities'
import type { PreloadApi } from '../../../../../preload/api-types'
import { readRetiredNameRegistryForRepo } from '../../../../../shared/worktree/naming/retired-name-cache'
import { EMPTY_RETIRED_NAME_REGISTRY } from '../../../../../shared/worktree/naming/retired-name-registry'
import { toRuntimeWorktreeSelector } from '../../../runtime/rpc/targets/runtime-worktree-selector'
import {
  callEnvironmentEnvelope,
  getWebRuntimeStatus,
  getRemoteRuntimeStatus,
  callRuntimeResult,
  callRuntimeResultWithOwner,
  withRuntimeWorktreeOwner
} from '../../runtime/client/web-runtime-calls'
import {
  invalidateRuntimeWorktreeCaches,
  pairingRevisionOf,
  requireActiveEnvironment,
  assertActiveEnvironment
} from '../../runtime/client/web-runtime-session'
import { callRuntimeDetectedWorktrees } from './web-runtime-worktree-catalog'
import { createWebWorktreeRemovalCalls } from './web-worktree-removal-calls'
import { noopUnsubscribe } from '../web-storage'
import { runApprovedSetupOnWebHost } from './web-approved-setup'
import { startWebWorkspaceSleep } from './web-workspace-sleep-notices'
import { translate } from '@/i18n/i18n'
import { webWorktreeAutoNameCalls } from './web-worktree-auto-name-calls'
import { errorMessage } from '../../../../../shared/errors/error-message'

// Past the host's two-minute chat stop, so a slow stop answers rather than timing out.
const WEB_WORKSPACE_SLEEP_TIMEOUT_MS = 150_000

function isConfirmedChatStop(receipt: WorkspaceChatStopReceipt): boolean {
  return (
    parseExecutionHostId(receipt?.executionHostId) !== null &&
    Array.isArray(receipt.stoppedSessionIds) &&
    receipt.stoppedSessionIds.every((id) => typeof id === 'string' && id.length > 0) &&
    (receipt.unprovenSessionIds === undefined ||
      (Array.isArray(receipt.unprovenSessionIds) && receipt.unprovenSessionIds.length === 0))
  )
}

async function sleepOnPairedHost(
  worktreeId: string,
  markChatsAsleep: boolean,
  hostGone: boolean,
  start: () => void
) {
  const params = { worktree: toRuntimeWorktreeSelector(worktreeId), markChatsAsleep }
  if (!hostGone) {
    start()
    return callRuntimeResult('worktree.sleep', params, WEB_WORKSPACE_SLEEP_TIMEOUT_MS)
  }

  // Never let a legacy decoder silently downgrade recovery to ordinary sleep. Pin the
  // write to the pairing and runtime that proved it understands the stronger request.
  const environment = requireActiveEnvironment()
  const selector = environment.id
  const revision = pairingRevisionOf(environment)
  const response = await getWebRuntimeStatus({ selector, timeoutMs: 15_000 })
  const status = unwrapRuntimeRpcResult(response)
  assertActiveEnvironment(selector)
  if (
    response.ok !== true ||
    typeof status?.runtimeId !== 'string' ||
    !status.runtimeId ||
    status.runtimeId !== response._meta?.runtimeId ||
    !Array.isArray(status.capabilities) ||
    !status.capabilities.every((capability) => typeof capability === 'string') ||
    !status.capabilities.includes(WORKTREE_SLEEP_HOST_GONE_RUNTIME_CAPABILITY)
  ) {
    throw new Error('host_gone_unsupported')
  }
  const recovery = await callEnvironmentEnvelope(
    selector,
    'worktree.sleep',
    { ...params, hostGone: true },
    WEB_WORKSPACE_SLEEP_TIMEOUT_MS,
    revision,
    status.runtimeId,
    undefined,
    // A started notice initiates local teardown, even when no sleep RPC reaches the host.
    { onDispatched: start }
  )
  const result = unwrapRuntimeRpcResult(recovery)
  // Only a matching outcome can finish a dispatched recovery as slept.
  if (
    recovery.ok !== true ||
    recovery._meta?.runtimeId !== status.runtimeId ||
    result?.worktreeId !== worktreeId ||
    (result.chatFailed !== undefined && typeof result.chatFailed !== 'boolean') ||
    (result.vmSuspendFailure !== undefined && typeof result.vmSuspendFailure !== 'string') ||
    (result.chatMoveRefusals !== undefined &&
      (!Array.isArray(result.chatMoveRefusals) || result.chatMoveRefusals.length !== 0)) ||
    (result.receipts !== undefined &&
      (!Array.isArray(result.receipts) || !result.receipts.every(isConfirmedChatStop)))
  ) {
    throw new Error('invalid_workspace_sleep_response')
  }
  if (result.failure !== undefined) {
    throw new Error(
      typeof result.failure === 'string' && result.failure
        ? result.failure
        : 'workspace_sleep_failed'
    )
  }
  return result
}

export function createWorktreesApi(): NonNullable<Partial<PreloadApi>['worktrees']> {
  return {
    // Older hosts return method_not_found; empty retired names preserve suggestions without blocking create.
    listRetiredNames: async ({ repoId }) => {
      try {
        return readRetiredNameRegistryForRepo(
          await callRuntimeResult<unknown>('worktree.listRetiredNames', { repo: repoId }),
          repoId
        )
      } catch {
        return EMPTY_RETIRED_NAME_REGISTRY
      }
    },
    listDetected: async ({ repoId }) => callRuntimeDetectedWorktrees(repoId),
    create: async (args) => {
      if (args.linkedItems !== undefined) {
        await assertAttachmentWriteSupported(args)
      }
      invalidateRuntimeWorktreeCaches()
      const owned = await callRuntimeResultWithOwner<RpcResultByMethod['worktree.create']>(
        'worktree.create',
        {
          repo: args.repoId,
          name: args.name,
          // Absent means user-typed, which is what the host must assume — so send it only when true.
          ...(args.nameWasGenerated ? { nameWasGenerated: true } : {}),
          ...(args.displayNameKind ? { displayNameKind: args.displayNameKind } : {}),
          baseBranch: args.baseBranch,
          ...(args.selectedGitMemberIds ? { selectedGitMemberIds: args.selectedGitMemberIds } : {}),
          ...(args.memberBaseBranches ? { memberBaseBranches: args.memberBaseBranches } : {}),
          compareBaseRef: args.compareBaseRef,
          branchNameOverride: args.branchNameOverride,
          ...(args.branchIntent ? { branchIntent: args.branchIntent } : {}),
          linkedIssue: args.linkedIssue,
          linkedPR: args.linkedPR,
          ...(args.linkedItems !== undefined ? { linkedItems: args.linkedItems } : {}),
          linkedLinearIssue: args.linkedLinearIssue,
          linkedLinearIssueWorkspaceId: args.linkedLinearIssueWorkspaceId,
          linkedLinearIssueOrganizationUrlKey: args.linkedLinearIssueOrganizationUrlKey,
          linkedGitLabIssue: args.linkedGitLabIssue,
          linkedGitLabMR: args.linkedGitLabMR,
          linkedBitbucketPR: args.linkedBitbucketPR,
          linkedAzureDevOpsPR: args.linkedAzureDevOpsPR,
          linkedGiteaPR: args.linkedGiteaPR,
          displayName: args.displayName,
          sparseCheckout: args.sparseCheckout,
          pushTarget: args.pushTarget,
          setupDecision: args.setupDecision,
          ...pickApprovedSetupHashes(args),
          createdWithAgent: args.createdWithAgent,
          pendingFirstAgentMessageRename: args.pendingFirstAgentMessageRename,
          ...(args.startup
            ? {
                startupCommand: args.startup.command,
                ...(args.startup.env ? { startupEnv: args.startup.env } : {}),
                ...(args.startup.launchConfig
                  ? { startupLaunchConfig: args.startup.launchConfig }
                  : {}),
                ...(args.startup.startupCommandDelivery
                  ? { startupCommandDelivery: args.startup.startupCommandDelivery }
                  : {}),
                activate: true
              }
            : {}),
          parentWorkspace: args.parentWorkspace,
          // Why: every create through this API is an in-app action, never the CLI's parent flag.
          ...(args.parentWorkspace || args.crossStoreParent
            ? { parentWorkspaceOrigin: 'manual' }
            : {}),
          ...(args.crossStoreParent ? { crossStoreParent: args.crossStoreParent } : {}),
          ...(args.comment ? { comment: args.comment } : {}),
          workspaceStatus: args.workspaceStatus,
          manualOrder: args.manualOrder,
          clientMutationId: args.clientMutationId,
          // Switch point: the host lists this creation under the window's id only on the dark path.
          ...(ORCA_SIDEBAR_INPUTS_IS_MAIN ? { creationId: args.creationId } : {})
        },
        WORKTREE_CREATE_TIMEOUT_MS
      )
      return {
        ...owned.result,
        worktree: withRuntimeWorktreeOwner(owned.result.worktree, owned.hostId)
      }
    },
    runApprovedSetup: runApprovedSetupOnWebHost,
    // Why: adoption verifies a desktop-owned hidden SSH target and is intentionally not a remote-server operation.
    adoptProvisionedRoot: () =>
      Promise.reject(
        new Error('Provisioned-root recipes require a direct SSH connection from the desktop app.')
      ),
    // Why: the runtime create path emits no two-phase progress, so the panel falls back to an indeterminate spinner.
    onCreateProgress: () => noopUnsubscribe,
    prefetchCreateBase: async ({ repoId, baseBranch }) => {
      await callRuntimeResult('worktree.prefetchCreateBase', {
        repo: repoId,
        baseBranch
      })
    },
    resolvePrBase: async ({
      repoId,
      prNumber,
      headRefName,
      baseRefName,
      isCrossRepository,
      wakeWslDistro
    }) =>
      callRuntimeResult(
        'worktree.resolvePrBase',
        {
          repo: repoId,
          prNumber,
          headRefName,
          baseRefName,
          isCrossRepository,
          ...(wakeWslDistro ? { wakeWslDistro } : {})
        },
        undefined,
        REVIEW_START_POINT_REPLY_TIMEOUT_MS
      ),
    resolveMrBase: async ({
      repoId,
      mrIid,
      sourceBranch,
      targetBranch,
      isCrossRepository,
      wakeWslDistro
    }) =>
      callRuntimeResult(
        'worktree.resolveMrBase',
        {
          repo: repoId,
          mrIid,
          sourceBranch,
          targetBranch,
          isCrossRepository,
          ...(wakeWslDistro ? { wakeWslDistro } : {})
        },
        undefined,
        REVIEW_START_POINT_REPLY_TIMEOUT_MS
      ),
    // Each workspace sleeps on the paired host, which runs its terminals, chats and VM.
    sleep: async ({ targets, markChatsAsleep, hostGone }) => {
      // Reject before fan-out. Separate worktree RPCs cannot detect an ambiguous batch.
      if (hostGone === true && targets.length !== 1) {
        throw new Error('host_gone_requires_one_workspace')
      }
      return Promise.all(
        targets.map(async ({ worktreeId }) => {
          let ended: ReturnType<typeof startWebWorkspaceSleep> | undefined
          try {
            const reply = await sleepOnPairedHost(
              worktreeId,
              markChatsAsleep === true,
              hostGone === true,
              () => {
                ended = startWebWorkspaceSleep(worktreeId)
              }
            )
            ended?.(!(hostGone && (reply?.chatFailed || reply?.vmSuspendFailure !== undefined)))
            return {
              worktreeId,
              ...(hostGone && reply?.vmSuspendFailure !== undefined
                ? { vmSuspendFailure: reply.vmSuspendFailure }
                : {}),
              chatFailed: reply?.chatFailed === true,
              receipts: Array.isArray(reply?.receipts) ? reply.receipts : []
            }
          } catch (error) {
            ended?.(false)
            return { worktreeId, failure: errorMessage(error), chatFailed: false, receipts: [] }
          }
        })
      )
    },
    // A web client runs no VM, so a reopen during a sleep changes nothing.
    sleepReopened: async () => {},
    resumeSleptPane: async () => false,
    retireStrandedSleepRecords: async () => {},
    ...createWebWorktreeRemovalCalls(),
    // Why: forget-locally clears a desktop workspace pinned to a dead SSH host; a paired web client has no such ghost state.
    forgetLocal: () => {
      throw new Error('Forgetting a workspace is unavailable in paired web clients.')
    },
    forceDeletePreservedBranch: (
      { worktreeId, branchName, expectedHead, hostId, runtimeOwner },
      beforeSend
    ) => {
      const selector = toRuntimeWorktreeSelector(worktreeId)
      return callRuntimeResult<RpcResultByMethod['worktree.forceDeleteBranch']>(
        'worktree.forceDeleteBranch',
        {
          worktree: runtimeOwner ? { selector, ...runtimeOwner } : selector,
          branchName,
          expectedHead,
          ...(hostId ? { hostId } : {})
        },
        undefined,
        undefined,
        beforeSend
      )
    },
    updateMeta: async ({ worktreeId, updates }) => {
      if (updates.linkedItems !== undefined) {
        await assertAttachmentWriteSupported(updates)
      }
      const legacySelection = getLegacyWorkspaceReviewSelectionUpdates(updates)
      if (legacySelection !== updates) {
        const environmentId = requireActiveEnvironment().id
        const status = await getRemoteRuntimeStatus()
        assertActiveEnvironment(environmentId)
        if (!status.capabilities?.includes(WORKTREE_LINKED_ITEMS_RUNTIME_CAPABILITY)) {
          updates = legacySelection
        }
      }
      const rpcUpdates =
        Object.hasOwn(updates, 'pushTarget') && updates.pushTarget === undefined
          ? { ...updates, pushTarget: null }
          : updates
      const owned = await callRuntimeResultWithOwner<RpcResultByMethod['worktree.set']>(
        'worktree.set',
        {
          worktree: toRuntimeWorktreeSelector(worktreeId),
          ...rpcUpdates
        }
      )
      return withRuntimeWorktreeOwner(owned.result.worktree, owned.hostId)
    },
    listLineage: async () => await callRuntimeResult('worktree.lineageList'),
    updateLineage: async ({ worktreeId, parentWorktreeId, noParent }) => {
      invalidateRuntimeWorktreeCaches()
      const result = await callRuntimeResult('worktree.set', {
        worktree: toRuntimeWorktreeSelector(worktreeId),
        parentWorktree: parentWorktreeId,
        noParent
      })
      return {
        lineage: result.worktree.lineage ?? null,
        ...(result.worktree.workspaceLineage !== undefined
          ? { workspaceLineage: result.worktree.workspaceLineage }
          : {})
      }
    },
    persistSortOrder: async ({ orderedIds, hostIds }) => {
      await callRuntimeResult('worktree.persistSortOrder', { orderedIds, hostIds })
    },
    // Why: the capture lives in desktop main memory, unexposed over pairing; the dialog falls back to the persisted excerpt.
    getBranchRenameFailureOutput: async () => null,
    ...webWorktreeAutoNameCalls,
    onBranchAutoRenameAttempt: () => noopUnsubscribe,
    onChanged: () => noopUnsubscribe,
    onGitStatusMetadataChanged: () => noopUnsubscribe,
    onHeadIdentitiesChanged: () => noopUnsubscribe,
    onMetadataSet: () => noopUnsubscribe,
    onUnreadChanged: () => noopUnsubscribe,
    onDiffCommentsChanged: () => noopUnsubscribe,
    onBaseStatus: () => noopUnsubscribe,
    onRemoteBranchConflict: () => noopUnsubscribe
  }
}

async function assertAttachmentWriteSupported(
  updates: { linkedItems?: WorkspaceAttachment[] } & WorkspaceAttachmentMutation
): Promise<void> {
  const environmentId = requireActiveEnvironment().id
  const status = await getRemoteRuntimeStatus()
  assertActiveEnvironment(environmentId)
  if (
    !status.capabilities?.includes(WORKTREE_LINKED_ITEMS_RUNTIME_CAPABILITY) ||
    (updates.linkedItemsBase !== undefined &&
      !status.capabilities?.includes(WORKTREE_LINKED_ITEMS_DELTA_RUNTIME_CAPABILITY))
  ) {
    throw new Error(
      translate(
        'workspace.attachments.updateRuntimeSafely',
        'Update the remote runtime to safely change workspace links'
      )
    )
  }
}
