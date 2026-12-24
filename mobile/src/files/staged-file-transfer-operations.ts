import * as z from 'zod'
import { STAGED_FILE_SAVE_METHODS } from '../../../src/shared/file-write/staged-file-save'
import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../transport/rpc/rpc-operation-result-reader'

export const stagedFileChunk = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'files.explorer-upload-chunk',
    method: STAGED_FILE_SAVE_METHODS.chunk,
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('explorer-upload-chunk-staged', z.unknown())
  })
)

/** Its own outcome is discarded: the failure that brought the caller here is the one to report. */
export const stagedFileAbort = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'files.explorer-upload-abort-or-skip',
    method: STAGED_FILE_SAVE_METHODS.abort,
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('explorer-upload-aborted', z.unknown())
  })
)
