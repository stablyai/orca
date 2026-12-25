import * as z from 'zod'
import { salvagedOptional, salvagingArray } from '../../../../src/shared/validation/zod-salvage'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'
import type { RpcCompatibleReader } from '../../transport/rpc/rpc-operation-contract'

export type MobileRepoBaseRefSummary = {
  readonly id: string
  readonly worktreeBaseRef: string | null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

const repoBaseRefSummariesReader: RpcCompatibleReader<
  unknown,
  'repo-base-refs',
  MobileRepoBaseRefSummary[]
> = (raw) => ({
  compatible: true,
  variant: 'repo-base-refs',
  value:
    isRecord(raw) && Array.isArray(raw.repos)
      ? raw.repos.flatMap((candidate): MobileRepoBaseRefSummary[] =>
          isRecord(candidate) && typeof candidate.id === 'string'
            ? [
                {
                  id: candidate.id,
                  worktreeBaseRef:
                    typeof candidate.worktreeBaseRef === 'string' ? candidate.worktreeBaseRef : null
                }
              ]
            : []
        )
      : [],
  salvage: { droppedPaths: [], droppedCount: 0 }
})

export const repoBaseRefListRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'repo.base-ref-list-or-skip',
    method: 'repo.list',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: repoBaseRefSummariesReader
  })
)

export type MobileDefaultBaseRef = {
  readonly baseRef: string | null
  // The host's stopped WSL distro kept it from looking, so a null base is unknown rather than none.
  readonly refused: boolean
}

const defaultBaseRefReader: RpcCompatibleReader<
  unknown,
  'default-base-ref',
  MobileDefaultBaseRef
> = (raw) => ({
  compatible: true,
  variant: 'default-base-ref',
  value: {
    baseRef:
      isRecord(raw) && typeof raw.defaultBaseRef === 'string'
        ? raw.defaultBaseRef.trim() || null
        : null,
    refused: isRecord(raw) && typeof raw.refusedWslDistro === 'string'
  },
  salvage: { droppedPaths: [], droppedCount: 0 }
})

export const repoDefaultBaseRefRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'repo.default-base-ref',
    method: 'repo.baseRefDefault',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: defaultBaseRefReader
  })
)

// Both search representations are supported; consumers choose refDetails or refs without requiring both.
export const repoBaseRefSearchSchema = z.looseObject({
  refs: salvagedOptional('refs', salvagingArray(z.string())),
  refDetails: salvagedOptional(
    'refDetails',
    salvagingArray(z.looseObject({ refName: z.string(), localBranchName: z.string() }))
  )
})

// Callers retain their refDetails-or-refs fallback; neither member is required for older hosts.
export const repoBaseRefSearchRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'repo.base-ref-search',
    method: 'repo.searchRefs',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('base-ref-search', repoBaseRefSearchSchema)
  })
)
