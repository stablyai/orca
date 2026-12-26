import * as z from 'zod'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import type { RpcCompatibleReader } from '../../transport/rpc/rpc-operation-contract'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'
import {
  gitBranchCompareResultSchema,
  gitCommitCompareResultSchema
} from '../branches/git-compare-reply-schema'
import { gitHistoryResultSchema } from '../history/git-history-reply-schema'
import {
  gitStatusHostPayloadSchema,
  gitStatusProjectionSchema,
  gitUpstreamStatusSchema
} from './git-status-reply-schema'
import type { MobileGitStatusHostPayload as MobileGitStatusResult } from './git-status-reply-schema'

// Changes keeps the host payload; the normalized reader drops rows/nulls malformed status and would alter its display.
export const gitStatusHostPayloadRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'git.status-host-payload',
    method: 'git.status',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('host-status-payload', gitStatusHostPayloadSchema)
  })
)

export const gitUpstreamStatusRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'git.upstream-status-or-skip',
    method: 'git.upstreamStatus',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('upstream-status', gitUpstreamStatusSchema)
  })
)

// Unreadable projected status remains null for callers’ fallback paths.
export const gitStatusProjectionReader: RpcCompatibleReader<
  unknown,
  'normalized-status',
  MobileGitStatusResult | null
> = rpcResultVariant('normalized-status', gitStatusProjectionSchema)

export const gitStatusProjectionRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'git.status-normalized',
    method: 'git.status',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: gitStatusProjectionReader
  })
)

export const gitHistoryRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'git.history-page',
    method: 'git.history',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('history-page', gitHistoryResultSchema)
  })
)

export const gitCommitCompareRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'git.commit-compare-entries',
    method: 'git.commitCompare',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('commit-compare', gitCommitCompareResultSchema)
  })
)

export const gitBranchCompareRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'git.branch-compare',
    method: 'git.branchCompare',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('branch-compare', gitBranchCompareResultSchema)
  })
)

// Older hosts refuse the method; the caller hides the menu item rather than failing.
export const gitRemoteCommitUrlRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'git.remote-commit-url',
    method: 'git.remoteCommitUrl',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('remote-commit-url', z.string().nullable())
  })
)
