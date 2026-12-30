import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { parseRelayedWslHostEnvironmentId } from '#shared/remote-runtime/relay/relayed-wsl-host-id'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import { showNestedWorktreePreservedBranchesToast } from '@/store/slices/worktrees/teardown/nested-worktree-preserved-branches-toast'
import { parseExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import type { RemoveWorktreeResult } from '#shared/worktree/create-types'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import { callRuntimeRpcResponse } from '../../../../runtime/rpc/calls/runtime-rpc-call'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { toRuntimeWorktreeSelector } from '../../../../runtime/rpc/targets/runtime-worktree-selector'
import type { RemoveWorktreeOptions } from './worktree-removal-options'
import {
  warnIfWorktreeBranchRecovery,
  type BranchRecoveryScope
} from '@/store/slices/worktrees/teardown/branch-recovery-toast'
import { warnIfDetachedCommitsNotSaved } from './unsaved-detached-commits-toast'
import {
  getUnfinishedWorktreeRemovalError,
  isWorktreeRemovalReplyLost,
  settleLostWorktreeRemovalReply
} from './host-worktree-removal-state'
import {
  readStructuredSessionTeardownRefusal,
  StructuredSessionTeardownRefusedError,
  type WorktreeRemovalRefusedReply
} from '#shared/worktree/removal/structured-session-teardown-refusal'
import { RuntimeRpcCallError } from '../../../../runtime/rpc/calls/runtime-rpc-result'
import { worktreeRemovalReplyTimeoutMs } from '#shared/worktree/removal/archive-hook-removal-gate'
import type { AppStoreGet } from '../../../types'

/** Carry hostId across every removal transport: repoId::path alone repeats across hosts and cannot identify the confirmed copy (STA-4343). */
export async function dispatchWorktreeRemoval(args: {
  worktreeId: string
  hostId: ExecutionHostId | undefined
  force: boolean | undefined
  skipArchive: boolean
  approvedArchiveHash?: string
  shownCheckoutId?: string | null
  get: AppStoreGet
  target: RuntimeClientTarget
  options: RemoveWorktreeOptions | undefined
  recordRuntime?: (runtimeId: string | undefined) => void
  proof?: { runtimeId: string; revision: () => number; samePairing: () => boolean }
  onRefused?: () => void
  /** Re-checks mid-flight ownership immediately before the destructive call. */
  assertCurrent: () => void
}): Promise<RemoveWorktreeResult> {
  const receiptId = args.proof ? createNonSecureContextUuid() : undefined
  const recoveryScope = {
    worktreeId: args.worktreeId,
    hostId: args.hostId,
    runtimeEnvironmentId: args.target.kind === 'environment' ? args.target.environmentId : undefined
  }
  let reply: RemoveWorktreeResult | WorktreeRemovalRefusedReply
  try {
    reply = await requestWorktreeRemoval(args, receiptId)
  } catch (error) {
    const lost = isWorktreeRemovalReplyLost(error)
    if (error instanceof RuntimeRpcCallError) {
      const data = error.response.error.data
      const refusal = readStructuredSessionTeardownRefusal(data)
      const retired =
        data &&
        typeof data === 'object' &&
        'branchCleanupRetired' in data &&
        data.branchCleanupRetired === true
      if (!retired && (!lost || refusal)) {
        args.onRefused?.()
      }
      if (refusal) {
        warnIfWorktreeBranchRecovery(refusal, recoveryScope)
        throw new StructuredSessionTeardownRefusedError(error.message, refusal.observation, {
          cause: error
        })
      }
    } else if (!lost && args.target.kind === 'local') {
      args.onRefused?.()
    }
    if (args.options?.mode === 'forget-local' || !lost) {
      throw error
    }
    const settle = () =>
      settleLostWorktreeRemovalReply(args.get, {
        worktreeId: args.worktreeId,
        hostId: args.hostId,
        replyError: error
      })
    if (!args.proof || !receiptId) {
      await settle()
      return { commitRecoveryUnknown: true }
    }
    const read = () => readConfirmedHostRow(args, receiptId, error)
    let confirmed = await read()
    if (confirmed.row?.removing) {
      await settle()
      confirmed = await read()
    }
    if (confirmed.row) {
      throw new Error(confirmed.row.removalError ?? getUnfinishedWorktreeRemovalError())
    }
    const { receipt } = confirmed
    if (!receipt || receipt.worktreeId !== args.worktreeId || receipt.hostId !== args.hostId) {
      throw error
    }
    reply = receipt.result
  }
  // The host answered: decode outside recovery, so no reply text can start it.
  const result = readWorktreeRemovalReply(reply, recoveryScope, args.onRefused)
  if (result?.replacementCheckoutAtPath === true) {
    args.onRefused?.()
  }
  showNestedWorktreePreservedBranchesToast(result?.nestedPreservedBranches)
  warnIfDetachedCommitsNotSaved(result)
  warnIfWorktreeBranchRecovery(result, recoveryScope)
  // An older relay can reconnect to a new runtime without checking which one receives the request.
  if (
    result?.preservedBranch &&
    !result.preservedBranchRuntimeId &&
    args.target.kind === 'environment' &&
    parseRelayedWslHostEnvironmentId(args.target.environmentId)
  ) {
    return { ...result, preservedBranch: { ...result.preservedBranch, head: undefined } }
  }
  return result
}

// A replacement server's empty listing cannot confirm a lost reply.
async function readConfirmedHostRow(
  {
    worktreeId,
    target,
    proof,
    skipArchive,
    options
  }: Parameters<typeof dispatchWorktreeRemoval>[0],
  removalReceiptId: string,
  replyError: unknown
) {
  if (!proof?.samePairing()) {
    throw replyError
  }
  const repo = getRepoIdFromWorktreeId(worktreeId)
  const read = () =>
    callRuntimeRpcResponse(
      target,
      'worktree.detectedList',
      { repo, acceptRepoCatalogKind: true, removalReceiptId },
      {
        expectedEnvironmentRuntimeId: proof.runtimeId,
        expectedEnvironmentPairingRevision: proof.revision(),
        timeoutMs: worktreeRemovalReplyTimeoutMs(
          !skipArchive,
          options?.approvedNestedWorktrees?.length
        )
      }
    )
  // Retry a broken connection once, only for the read. Only a deletion refusal may forget a stale mirror.
  const { result, _meta } = await read().catch((error) => {
    if (proof.samePairing() && isWorktreeRemovalReplyLost(error)) {
      return read().catch(() => {
        throw replyError
      })
    }
    throw replyError
  })
  if (_meta?.runtimeId !== proof.runtimeId || !result.authoritative || result.repoId !== repo) {
    throw replyError
  }
  return {
    row: result.worktrees.find((row) => row.id === worktreeId),
    receipt: result.removalReceipt
  }
}

function readWorktreeRemovalReply(
  reply: RemoveWorktreeResult | WorktreeRemovalRefusedReply,
  recoveryScope: BranchRecoveryScope,
  onRefused?: () => void
): RemoveWorktreeResult {
  // `!reply`: existing callers already tolerate an undefined reply from stale harnesses.
  if (!reply || !('refused' in reply)) {
    return reply
  }
  const refusal = readStructuredSessionTeardownRefusal(reply.refused)
  if (refusal && typeof reply.message === 'string') {
    onRefused?.()
    warnIfWorktreeBranchRecovery(refusal, recoveryScope)
    throw new StructuredSessionTeardownRefusedError(reply.message, refusal.observation)
  }
  // Malformed proof is no proof: a plain failure, never a session reason and never a lost reply.
  throw new Error(
    typeof reply.message === 'string' ? reply.message : getUnfinishedWorktreeRemovalError()
  )
}

async function requestWorktreeRemoval(
  args: Parameters<typeof dispatchWorktreeRemoval>[0],
  receiptId: string | undefined
): Promise<RemoveWorktreeResult | WorktreeRemovalRefusedReply> {
  const { worktreeId, hostId, force, skipArchive, target, options, proof } = args
  const forgetLocalOnly = options?.mode === 'forget-local'
  const approved = {
    ...(args.approvedArchiveHash === undefined
      ? {}
      : { approvedArchiveHash: args.approvedArchiveHash }),
    ...(args.shownCheckoutId === undefined ? {} : { shownCheckoutId: args.shownCheckoutId })
  }
  const snapshotPruneBatch = options?.snapshotPruneBatchId
    ? { snapshotPruneBatchId: options.snapshotPruneBatchId }
    : {}
  if (forgetLocalOnly) {
    return window.api.worktrees.forgetLocal({
      worktreeId,
      hostId,
      ...snapshotPruneBatch,
      ...(options?.requirePhysicalStop === true ? { requirePhysicalStop: true } : {}),
      ...(options?.requireOrphanedProject === true ? { requireOrphanedProject: true } : {})
    })
  }
  const beforeSend = () => {
    options?.assertBeforeDispatch?.()
    args.assertCurrent()
  }
  if (target.kind === 'local') {
    beforeSend()
    return window.api.worktrees.remove({
      worktreeId,
      hostId,
      force,
      ...(options?.approvedNestedWorktrees
        ? { approvedNestedWorktrees: options.approvedNestedWorktrees }
        : {}),
      allowUnverifiedPtyStop: options?.allowUnverifiedPtyStop === true,
      allowFailedArchiveHook: options?.allowFailedArchiveHook === true,
      skipArchive,
      ...approved,
      ...snapshotPruneBatch,
      ...(options?.requireMissingCheckout === true ? { requireMissingCheckout: true } : {})
    })
  }
  const selector = toRuntimeWorktreeSelector(worktreeId)
  const effectiveHostId = proof ? hostId : qualifyRuntimeCallHost(target, hostId)
  const { result, _meta } = await callRuntimeRpcResponse<RpcResultByMethod['worktree.rm']>(
    target,
    'worktree.rm',
    {
      worktree: proof ? { selector, runtimeId: proof.runtimeId, receiptId } : selector,
      ...(proof ? { waitForBackgroundRemoval: true } : {}),
      supportsManualBranchRetry: true,
      ...(effectiveHostId ? { hostId: effectiveHostId } : {}),
      force,
      allowUnverifiedPtyStop: options?.allowUnverifiedPtyStop === true,
      // Send waiver only when true; older hosts silently strip unknown params at this version boundary.
      ...(options?.allowFailedArchiveHook === true ? { allowFailedArchiveHook: true } : {}),
      ...(options?.approvedNestedWorktrees
        ? { approvedNestedWorktrees: options.approvedNestedWorktrees }
        : {}),
      ...(options?.requireMissingCheckout === true ? { requireMissingCheckout: true } : {}),
      ...approved,
      runHooks: !skipArchive
    },
    {
      // Why (#19334): the host may run an archive hook before it decides anything, then waits for
      // Git's delete before it replies; outlast both when a hook can run.
      timeoutMs: worktreeRemovalReplyTimeoutMs(
        !skipArchive,
        options?.approvedNestedWorktrees?.length
      ),
      expectedEnvironmentRuntimeId: proof?.runtimeId,
      expectedEnvironmentPairingRevision: proof?.revision(),
      beforeSend,
      // Deleting a workspace is the user's act: it may wake an idle-stopped WSL host (#46567).
      wake: true
    }
  )
  args.recordRuntime?.(_meta?.runtimeId)
  return result
}

export function qualifyRuntimeCallHost(
  target: RuntimeClientTarget,
  hostId: ExecutionHostId | undefined
): ExecutionHostId | undefined {
  const parsedHost = parseExecutionHostId(hostId)
  if (
    target.kind === 'environment' &&
    parsedHost?.kind === 'runtime' &&
    parsedHost.environmentId === target.environmentId
  ) {
    return undefined
  }
  return hostId
}
