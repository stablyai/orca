import { BranchRecoveryError } from '../../../git/worktrees/removal/branch-recovery-error'
import { BranchSwitchLandedWithWarningError } from '../../../git/worktrees/checkout/branch-switch'
import { mapBrowserError } from './browser-error-response'
import { ZodError } from 'zod'
import {
  InvalidArgumentError,
  formatZodError,
  type RpcEnvelopeMeta,
  type RpcRequest,
  type RpcResponse
} from '../core'

import { computerUseErrorRecoveryData } from '../../../../shared/computer/computer-use-error-recovery'
import { errorResponse, mapEmulatorError, mapRuntimeError } from './rpc-response'
import { PluginHookDeniedError } from '../../../plugins/hooks/plugin-hook-dispatch'
import { toldClientWriteRefusals } from '../methods/client-writes/client-write-answers'
import { CLIENT_WRITE_REFUSED } from '#shared/rpc-contract/client-writes/client-write-params'
import { OrchestrationError } from '../../orchestration/orchestration-error'
import { withEffectFreeRefusal } from './effect-free-refusal'
import { retiredBranchCleanupErrors } from '../../repositories/runtime-preserved-branch-cleanup'
import {
  FILE_WRITE_REFUSED_CODE,
  FileWriteRefusedError
} from '../../../../shared/file-write/file-write-disk-precondition'
import {
  findWorktreeCreatePartialError,
  WORKTREE_CREATE_PARTIAL_CODE
} from '#shared/new-workspace/worktree-create-partial'

export function invalidArgumentResponse(
  request: RpcRequest,
  meta: RpcEnvelopeMeta,
  message: string,
  data?: InvalidArgumentError['data']
): RpcResponse {
  return errorResponse(
    request.id,
    meta,
    'invalid_argument',
    message,
    request.method.startsWith('computer.') ? computerUseErrorRecoveryData('invalid_argument') : data
  )
}

export function mapDispatcherError(
  request: RpcRequest,
  meta: RpcEnvelopeMeta,
  error: unknown
): RpcResponse {
  const partial =
    request.method === 'worktree.create' || request.method === 'agent.launch'
      ? findWorktreeCreatePartialError(error)
      : null
  const mapped = partial
    ? errorResponse(request.id, meta, WORKTREE_CREATE_PARTIAL_CODE, partial.message, partial.data)
    : mapErrorByKind(request, meta, error)
  const reply = withEffectFreeRefusal(request, error, mapped)
  if (
    !reply.ok &&
    request.method === 'worktree.rm' &&
    error instanceof Error &&
    (retiredBranchCleanupErrors.has(error) ||
      (error.cause instanceof Error && retiredBranchCleanupErrors.has(error.cause)))
  ) {
    const data = reply.error.data
    reply.error.data = { ...(typeof data === 'object' ? data : {}), branchCleanupRetired: true }
  }
  if (
    !reply.ok &&
    request.method === 'clientWrite.answer' &&
    error instanceof Error &&
    toldClientWriteRefusals.has(error)
  ) {
    const data = reply.error.data
    reply.error.data = { ...(typeof data === 'object' ? data : {}), [CLIENT_WRITE_REFUSED]: true }
  }
  return reply
}

function mapErrorByKind(request: RpcRequest, meta: RpcEnvelopeMeta, error: unknown): RpcResponse {
  if (request.method === 'worktree.forceDeleteBranch' && error instanceof BranchRecoveryError) {
    return errorResponse(request.id, meta, 'runtime_error', error.message, {
      branchRecovery: error.result.branchRecovery.status
    })
  }
  if (request.method === 'git.checkout' && error instanceof BranchSwitchLandedWithWarningError) {
    return errorResponse(request.id, meta, 'runtime_error', error.message, {
      outcome: 'landed-with-warning'
    })
  }
  if (
    request.method === 'orchestration.workerStart' &&
    error instanceof OrchestrationError &&
    error.code === 'runtime_unavailable'
  ) {
    return errorResponse(request.id, meta, error.code, error.message, error.data)
  }
  if (error instanceof ZodError) {
    return invalidArgumentResponse(request, meta, formatZodError(error))
  }
  if (error instanceof InvalidArgumentError) {
    return invalidArgumentResponse(request, meta, error.message, error.data)
  }
  if (error instanceof PluginHookDeniedError) {
    // Final, not transient: a retry sends the same refused action.
    return errorResponse(request.id, meta, error.code, error.message, error.data)
  }
  if (error instanceof FileWriteRefusedError) {
    // Nothing was written, so a client may keep the operation to retry.
    return errorResponse(request.id, meta, FILE_WRITE_REFUSED_CODE, error.message)
  }
  if (request.method.startsWith('browser.')) {
    return mapBrowserError(request.id, meta, error)
  }
  if (request.method.startsWith('emulator.')) {
    return mapEmulatorError(request.id, meta, error)
  }
  return mapRuntimeError(request.id, meta, error)
}
