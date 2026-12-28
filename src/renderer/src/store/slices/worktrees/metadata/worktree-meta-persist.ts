import { assertWorkspaceAttachmentWriteCapability } from '../../../../runtime/workspace-links/runtime-workspace-attachment-capabilities'
import type { WorkspaceAttachmentMutation } from '../../../../../../shared/workspace-attachments/workspace-attachment-mutation'
import { getLegacyWorkspaceReviewSelectionUpdates } from '../../../../../../shared/workspace-attachments/workspace-attachment-legacy'
import { WORKTREE_LINKED_ITEMS_RUNTIME_CAPABILITY } from '../../../../../../shared/workspace-attachments/workspace-attachment-capabilities'
import {
  assertRuntimeEnvironmentCapability,
  runtimeEnvironmentSupportsCapability
} from '../../../../runtime/rpc/compatibility/runtime-capability-proof'
import { callRuntimeRpc } from '../../../../runtime/rpc/calls/runtime-rpc-call'
import { TASK_SOURCE_CONTEXT_RUNTIME_CAPABILITY } from '../../../../../../shared/work-items/task-source-runtime-capabilities'
import {
  WORKTREE_RENAME_ERROR_DISMISS_RUNTIME_CAPABILITY,
  WORKTREE_GITHUB_PR_SUPPRESSION_RUNTIME_CAPABILITY,
  WORKTREE_LINKED_WORK_ITEM_CONTEXT_RUNTIME_CAPABILITY
} from '../../../../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import { toRuntimeWorktreeSelector } from '../../../../runtime/rpc/targets/runtime-worktree-selector'
import { translate } from '@/i18n/i18n'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { WorktreeMeta } from '../../../../../../shared/worktree/meta-types'
import type { Worktree } from '#shared/worktree/types'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { DEFAULT_WORKSPACE_STATUS_ID } from '#shared/workspace/status/workspace-statuses'
import {
  ownsWorkspaceStatusCatalog,
  statusRelocationTarget
} from '@/web/runtime/client/web-active-environment-ref'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { encodeMetaClearsForRuntimeRpc } from './hosted-review-link-update-encoding'
import { sharedBotHostFor } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { trackWorkspaceUnreadWrite } from '../../workspace-attention/saved-workspace-unread'
import { isLocalSharedUnreadUpdate } from '../../workspace-attention/shared-workspace-unread'

type PendingWorktreeMetaWrite = {
  worktreeId: string
  executionHostId?: ExecutionHostId
}

const pendingStatusWrites = new Set<PendingWorktreeMetaWrite>()
const pendingDisplayNameWrites = new Set<PendingWorktreeMetaWrite>()
const pendingManualOrderWrites = new Set<PendingWorktreeMetaWrite>()

function pendingWorktreeMetaWriteMatches(
  write: PendingWorktreeMetaWrite,
  worktreeId: string,
  executionHostId?: ExecutionHostId
): boolean {
  return (
    write.worktreeId === worktreeId &&
    (write.executionHostId === undefined ||
      executionHostId === undefined ||
      write.executionHostId === executionHostId)
  )
}

function hasPendingWorktreeMetaWrite(
  writes: ReadonlySet<PendingWorktreeMetaWrite>,
  worktreeId: string,
  executionHostId?: ExecutionHostId
): boolean {
  for (const write of writes) {
    if (pendingWorktreeMetaWriteMatches(write, worktreeId, executionHostId)) {
      return true
    }
  }
  return false
}

function trackPendingWorktreeMetaWrite(
  writes: Set<PendingWorktreeMetaWrite>,
  operation: Promise<unknown>,
  write: PendingWorktreeMetaWrite
): void {
  writes.add(write)
  void operation.then(
    () => writes.delete(write),
    () => writes.delete(write)
  )
}

export function isStatusPersistencePending(worktreeId: string, executionHostId: ExecutionHostId) {
  return hasPendingWorktreeMetaWrite(pendingStatusWrites, worktreeId, executionHostId)
}

export async function withPendingStatusWrite<T>(
  write: PendingWorktreeMetaWrite,
  operation: () => Promise<T>
): Promise<T> {
  pendingStatusWrites.add(write)
  try {
    return await operation()
  } finally {
    pendingStatusWrites.delete(write)
  }
}

export function hasPendingDisplayNamePersistence(): boolean {
  return pendingDisplayNameWrites.size > 0
}

export function isDisplayNamePersistencePending(
  worktreeId: string,
  executionHostId?: ExecutionHostId
): boolean {
  return hasPendingWorktreeMetaWrite(pendingDisplayNameWrites, worktreeId, executionHostId)
}

export function hasPendingManualOrderPersistence(): boolean {
  return pendingManualOrderWrites.size > 0
}

export function isManualOrderPersistencePending(
  worktreeId: string,
  executionHostId?: ExecutionHostId
): boolean {
  return hasPendingWorktreeMetaWrite(pendingManualOrderWrites, worktreeId, executionHostId)
}

/** An instance change requires a fresh listing instead of patching the old row. */
export async function relocateWorktreeStatus(
  target: RuntimeClientTarget,
  worktree: Worktree | undefined,
  executionHostId: ExecutionHostId | undefined,
  to: string,
  expectedEnvironmentRuntimeId?: string,
  operationId?: string
) {
  if (!worktree) {
    return undefined
  }
  const from = worktree.workspaceStatus ?? DEFAULT_WORKSPACE_STATUS_ID
  if (from === to) {
    return savedStatus(worktree)
  }
  const { id: worktreeId, instanceId, identity } = worktree
  target = statusRelocationTarget(target)
  const catalogOnOwner = ownsWorkspaceStatusCatalog(target)
  const revision = worktree.workspaceStatusRevision ?? 0
  const relocateStatus = { from, to, instanceId, catalogOnOwner, revision, operationId }
  const saved =
    target.kind === 'local'
      ? await window.api.worktrees.updateMeta({
          worktreeId,
          executionHostId,
          updates: {},
          relocateStatus
        })
      : (
          await callRuntimeRpc(
            target,
            'worktree.set',
            {
              worktree: identity?.key
                ? `identity:${identity.key}`
                : toRuntimeWorktreeSelector(worktreeId),
              relocateStatus
            },
            { timeoutMs: 15_000, expectedEnvironmentRuntimeId }
          )
        ).worktree
  if (operationId && saved?.workspaceStatusMoveId === operationId && saved.workspaceStatus !== to) {
    throw new Error('Workspace status relocation was superseded')
  }
  if (saved && saved.instanceId !== instanceId) {
    return undefined
  }
  const status = saved?.workspaceStatus ?? DEFAULT_WORKSPACE_STATUS_ID
  if (!saved || (status === from && (saved.workspaceStatusRevision ?? 0) === revision)) {
    throw new Error('Workspace status relocation was not applied')
  }
  return savedStatus(saved)
}

export function savedStatus(saved: Worktree) {
  return {
    workspaceStatus: saved.workspaceStatus ?? DEFAULT_WORKSPACE_STATUS_ID,
    workspaceStatusRevision: saved.workspaceStatusRevision,
    workspaceStatusMoveId: saved.workspaceStatusMoveId
  }
}

export function persistWorktreeMeta(
  target: RuntimeClientTarget,
  worktreeId: string,
  updates: Partial<WorktreeMeta> & WorkspaceAttachmentMutation,
  executionHostId?: ExecutionHostId,
  identityKey?: string
): Promise<Worktree | null | undefined> {
  const operation = persistWorktreeMetaUntracked(
    target,
    worktreeId,
    updates,
    executionHostId,
    identityKey
  )
  if ('displayName' in updates) {
    trackPendingWorktreeMetaWrite(pendingDisplayNameWrites, operation, {
      worktreeId,
      executionHostId
    })
  }
  if ('manualOrder' in updates) {
    trackPendingWorktreeMetaWrite(pendingManualOrderWrites, operation, {
      worktreeId,
      executionHostId
    })
  }
  if ('isUnread' in updates) {
    trackWorkspaceUnreadWrite(worktreeId, operation)
  }
  return operation
}

async function persistWorktreeMetaUntracked(
  target: RuntimeClientTarget,
  worktreeId: string,
  updates: Partial<WorktreeMeta> & WorkspaceAttachmentMutation,
  executionHostId?: ExecutionHostId,
  identityKey?: string
): Promise<Worktree | null | undefined> {
  if (target.kind === 'local') {
    return window.api.worktrees.updateMeta({
      worktreeId,
      ...(executionHostId ? { executionHostId } : {}),
      updates
    })
  }
  // Shared-agent unread marks stay local; the owner's host refuses writes and owns its own marks.
  if (sharedBotHostFor(target) !== null && isLocalSharedUnreadUpdate(updates)) {
    return
  }
  await assertWorkspaceAttachmentWriteCapability(target, updates)
  if (updates.firstAgentMessageRenameError === null && updates.displayName === undefined) {
    await assertRuntimeEnvironmentCapability(
      target.environmentId,
      WORKTREE_RENAME_ERROR_DISMISS_RUNTIME_CAPABILITY,
      translate(
        'auto.store.slices.worktrees.metadata.worktree.meta.persist.dismissRenameError',
        'Update the remote runtime to dismiss auto-name errors'
      )
    )
  }
  // Old worktree.set strips unknown keys, including clears; gate by presence so dropped fields cannot strand hidden review links.
  if (
    target.kind === 'environment' &&
    ('linkedWorkItem' in updates || 'linkedTaskSourceContext' in updates)
  ) {
    await assertRuntimeEnvironmentCapability(
      target.environmentId,
      WORKTREE_LINKED_WORK_ITEM_CONTEXT_RUNTIME_CAPABILITY,
      translate(
        'auto.store.slices.worktrees.metadata.worktree.meta.persist.877e3638d8',
        'Update the remote runtime to change this workspace’s linked issue'
      )
    )
  }
  // task-source-context.v1 is a sound proxy for the Linear keys: #5322 added them
  // to the schema and is an ancestor of the commit introducing that capability.
  if (target.kind === 'environment' && 'linkedLinearIssue' in updates) {
    await assertRuntimeEnvironmentCapability(
      target.environmentId,
      TASK_SOURCE_CONTEXT_RUNTIME_CAPABILITY,
      translate(
        'auto.store.slices.worktrees.metadata.worktree.meta.persist.4367540861',
        'Update the remote runtime to link Linear issues'
      )
    )
  }
  let compatibleUpdates = updates
  const legacySelection = getLegacyWorkspaceReviewSelectionUpdates(updates)
  if (
    legacySelection !== updates &&
    target.kind === 'environment' &&
    !(await runtimeEnvironmentSupportsCapability(
      target.environmentId,
      WORKTREE_LINKED_ITEMS_RUNTIME_CAPABILITY
    ))
  ) {
    compatibleUpdates = legacySelection
  }
  if (target.kind === 'environment' && 'suppressedGitHubPR' in updates) {
    if (typeof updates.suppressedGitHubPR === 'number' && updates.suppressedGitHubPR > 0) {
      await assertRuntimeEnvironmentCapability(
        target.environmentId,
        WORKTREE_GITHUB_PR_SUPPRESSION_RUNTIME_CAPABILITY,
        translate(
          'auto.store.slices.worktrees.metadata.worktree.meta.persist.github.pr.suppression',
          'Update the remote runtime to unlink GitHub pull requests'
        )
      )
    } else if (
      updates.suppressedGitHubPR === null &&
      !(await runtimeEnvironmentSupportsCapability(
        target.environmentId,
        WORKTREE_GITHUB_PR_SUPPRESSION_RUNTIME_CAPABILITY
      ))
    ) {
      const olderHostUpdates = { ...compatibleUpdates }
      delete olderHostUpdates.suppressedGitHubPR
      compatibleUpdates = olderHostUpdates
    }
  }
  return (
    await callRuntimeRpc<RpcResultByMethod['worktree.set']>(
      target,
      'worktree.set',
      {
        worktree: identityKey ? `identity:${identityKey}` : toRuntimeWorktreeSelector(worktreeId),
        ...encodeMetaClearsForRuntimeRpc(compatibleUpdates)
      },
      { timeoutMs: 15_000 }
    )
  ).worktree
}
