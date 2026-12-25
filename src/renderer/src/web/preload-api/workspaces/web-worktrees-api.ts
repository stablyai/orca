import type { Worktree, WorkspaceAttachment } from '../../../../../shared/worktree/types'
import type { WorkspaceAttachmentMutation } from '../../../../../shared/workspace-attachments/workspace-attachment-mutation'
import { getLegacyWorkspaceReviewSelectionUpdates } from '../../../../../shared/workspace-attachments/workspace-attachment-legacy'
import {
  WORKTREE_LINKED_ITEMS_RUNTIME_CAPABILITY,
  WORKTREE_LINKED_ITEMS_DELTA_RUNTIME_CAPABILITY
} from '../../../../../shared/workspace-attachments/workspace-attachment-capabilities'
import type { PreloadApi } from '../../../../../preload/api-types'
import type { ForceDeleteWorktreeBranchResult } from '../../../../../shared/worktree/create-types'
import type {
  WorkspaceLineage,
  WorktreeLineage
} from '../../../../../shared/worktree/lineage-types'
import { readRetiredNameRegistryForRepo } from '../../../../../shared/worktree/naming/retired-name-cache'
import { EMPTY_RETIRED_NAME_REGISTRY } from '../../../../../shared/worktree/naming/retired-name-registry'
import { toRuntimeWorktreeSelector } from '../../../runtime/rpc/targets/runtime-worktree-selector'
import {
  getRemoteRuntimeStatus,
  callRuntimeResult,
  callRuntimeResultWithOwner,
  withRuntimeWorktreeOwner
} from '../../runtime/client/web-runtime-calls'
import {
  invalidateRuntimeWorktreeCaches,
  requireActiveEnvironment,
  assertActiveEnvironment
} from '../../runtime/client/web-runtime-session'
import { callRuntimeDetectedWorktrees } from './web-runtime-worktree-catalog'
import { createWebWorktreeRemovalCalls } from './web-worktree-removal-calls'
import { noopUnsubscribe } from '../web-storage'
import { runApprovedSetupOnWebHost } from './web-approved-setup'
import { emitWebWorkspaceSleep } from './web-workspace-sleep-notices'
import { translate } from '@/i18n/i18n'
import { webWorktreeAutoNameCalls } from './web-worktree-auto-name-calls'
import type { WorkspaceSleepOutcome } from '../../../../../shared/workspace/lifecycle/workspace-sleep'
import { errorMessage } from '../../../../../shared/errors/error-message'
import { buildWebWorktreeCreateParams } from './web-worktree-create-payload'

// Past the host's two-minute chat stop, so a slow stop answers rather than timing out.
const WEB_WORKSPACE_SLEEP_TIMEOUT_MS = 150_000
const WEB_WORKTREE_CREATE_TIMEOUT_MS = 10 * 60_000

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
      const owned = await callRuntimeResultWithOwner<{ worktree: Worktree }>(
        'worktree.create',
        buildWebWorktreeCreateParams(args),
        undefined,
        WEB_WORKTREE_CREATE_TIMEOUT_MS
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
      callRuntimeResult('worktree.resolvePrBase', {
        repo: repoId,
        prNumber,
        headRefName,
        baseRefName,
        isCrossRepository,
        ...(wakeWslDistro ? { wakeWslDistro } : {})
      }),
    resolveMrBase: async ({
      repoId,
      mrIid,
      sourceBranch,
      targetBranch,
      isCrossRepository,
      wakeWslDistro
    }) =>
      callRuntimeResult('worktree.resolveMrBase', {
        repo: repoId,
        mrIid,
        sourceBranch,
        targetBranch,
        isCrossRepository,
        ...(wakeWslDistro ? { wakeWslDistro } : {})
      }),
    // Each workspace sleeps on the paired host, which runs its terminals, chats and VM.
    sleep: async ({ targets, markChatsAsleep }) =>
      Promise.all(
        targets.map(async ({ worktreeId }) => {
          emitWebWorkspaceSleep({ worktreeId, phase: 'started' })
          const ended = (slept: boolean): void =>
            emitWebWorkspaceSleep({
              worktreeId,
              phase: 'ended',
              slept,
              stoppedPtyIds: null,
              records: null
            })
          try {
            const reply = await callRuntimeResult<Partial<WorkspaceSleepOutcome>>(
              'worktree.sleep',
              {
                worktree: toRuntimeWorktreeSelector(worktreeId),
                markChatsAsleep: markChatsAsleep === true
              },
              // Why: the host stops the workspace's chats too, which can take up to two minutes.
              WEB_WORKSPACE_SLEEP_TIMEOUT_MS
            )
            ended(true)
            return {
              worktreeId,
              chatFailed: reply?.chatFailed === true,
              receipts: Array.isArray(reply?.receipts) ? reply.receipts : []
            }
          } catch (error) {
            ended(false)
            const failure = errorMessage(error)
            return { worktreeId, failure, chatFailed: false, receipts: [] }
          }
        })
      ),
    // A web client runs no VM, so a reopen during a sleep changes nothing.
    sleepReopened: async () => {},
    resumeSleptPane: async () => false,
    retireStrandedSleepRecord: async () => {},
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
      return callRuntimeResult<ForceDeleteWorktreeBranchResult>(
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
      const owned = await callRuntimeResultWithOwner<{ worktree: Worktree }>('worktree.set', {
        worktree: toRuntimeWorktreeSelector(worktreeId),
        ...rpcUpdates
      })
      return withRuntimeWorktreeOwner(owned.result.worktree, owned.hostId)
    },
    listLineage: async () =>
      await callRuntimeResult<{
        lineage: Record<string, WorktreeLineage>
        workspaceLineage?: Record<string, WorkspaceLineage>
        crossStoreLineage?: Record<string, unknown>
        installationId?: string
      }>('worktree.lineageList'),
    updateLineage: async ({ worktreeId, parentWorktreeId, noParent }) => {
      invalidateRuntimeWorktreeCaches()
      const result = await callRuntimeResult<{
        worktree: Worktree & {
          lineage?: WorktreeLineage | null
          workspaceLineage?: WorkspaceLineage | null
        }
      }>('worktree.set', {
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
