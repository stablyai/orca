import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { LocalBaseBranchSyncResult } from '../../../../../../shared/worktree/base-refs/local-base-branch-sync'

/** Where one Sync operation runs: the created workspace on its host, and its repo. */
export type SyncCallTarget = {
  runtimeTarget: RuntimeClientTarget
  worktreeId: string
  repoId: string
}

type SyncStatus = LocalBaseBranchSyncResult | { status: 'running' | 'unknown' }

const STATUS_CHECK_DELAYS_MS = [1_000, 3_000, 6_000]

export function operationParams(ctx: SyncCallTarget, operationId: string) {
  return {
    worktree: toRuntimeWorktreeSelector(ctx.worktreeId),
    repoId: ctx.repoId,
    operationId
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** After a lost reply: ask the host how the operation ended, a bounded number of times. */
export async function settleLostSync(
  ctx: SyncCallTarget,
  operationId: string
): Promise<LocalBaseBranchSyncResult> {
  for (const wait of STATUS_CHECK_DELAYS_MS) {
    await delay(wait)
    const status = await callRuntimeRpc<SyncStatus>(
      ctx.runtimeTarget,
      'git.localBaseBranchSyncStatus',
      operationParams(ctx, operationId),
      // On a timer, so it never reconnects a host whose server is down.
      { timeoutMs: 15_000, wake: true, personAsked: false }
    ).catch((): SyncStatus => ({ status: 'running' }))
    if (status.status === 'unknown') {
      break
    }
    if (status.status === 'synced' || status.status === 'failed' || status.status === 'uncertain') {
      return status
    }
  }
  return { status: 'uncertain' }
}
