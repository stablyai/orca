import { validCleanupRequest } from '#shared/rpc-contract/workspaces/cleanup-preconditions'
import { getCompiledSchema } from '../../../schema-validation/zod-schema-compilation'
import {
  formatZodError,
  type RpcAnyMethodDeclaration,
  type RpcEnvelopeMeta,
  type RpcRequest,
  type RpcResponse
} from '../core'
import { invalidArgumentResponse } from '../responses/dispatcher-error-response'

export function parseRpcRequestParams(
  request: RpcRequest,
  method: RpcAnyMethodDeclaration,
  meta: RpcEnvelopeMeta
): { value: unknown; error?: undefined } | { value?: undefined; error: RpcResponse } {
  if (method.params === null) {
    return { value: undefined }
  }
  const raw = request.params
  if (
    raw &&
    typeof raw === 'object' &&
    [
      'worktree.rm',
      'folderWorkspace.delete',
      'worktree.archive',
      'terminal.closeAll',
      'terminal.close',
      'terminal.closeTab',
      'terminal.stop',
      'terminal.sleep'
    ].includes(request.method) &&
    Object.keys(raw).some((key) => /^(?:precond|expect|requireNoLive)/i.test(key)) &&
    (!('preconditions' in raw) ||
      Object.keys(raw).some(
        (key) => key !== 'preconditions' && /^(?:precond|expect|requireNoLive)/i.test(key)
      ) ||
      !validCleanupRequest(request.method, { ...raw }))
  ) {
    return {
      error: invalidArgumentResponse(
        request,
        meta,
        'Invalid cleanup conditions or conflicting options.'
      )
    }
  }
  const result = getCompiledSchema(method.params).safeParse(request.params ?? {})
  if (!result.success) {
    return {
      error: invalidArgumentResponse(request, meta, formatZodError(result.error))
    }
  }
  return { value: result.data }
}
