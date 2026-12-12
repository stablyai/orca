import { getCompiledSchema } from '../../../schema-validation/zod-schema-compilation'
import {
  formatZodError,
  type RpcAnyMethodDeclaration,
  type RpcEnvelopeMeta,
  type RpcRequest,
  type RpcResponse
} from '../core'
import { invalidArgumentResponse } from '../responses/dispatcher-error-response'
import {
  parseRpcParamsTolerantly,
  readCriticalParams
} from '../../../../shared/rpc-contract/rpc-params-tolerant-parse'

export function parseRpcRequestParams(
  request: RpcRequest,
  method: RpcAnyMethodDeclaration,
  meta: RpcEnvelopeMeta
): { value: unknown; error?: undefined } | { value?: undefined; error: RpcResponse } {
  // `crit` is an untrusted envelope field that older hosts never read.
  const critical = readCriticalParams('crit' in request ? request.crit : undefined)
  if (critical === null) {
    return {
      error: invalidArgumentResponse(request, meta, 'crit must be an array of JSON Pointers')
    }
  }
  const result = parseRpcParamsTolerantly(
    method.params === null ? null : getCompiledSchema(method.params),
    request.params ?? {},
    critical
  )
  if (result.ok) {
    return { value: result.value }
  }
  return {
    error: invalidArgumentResponse(
      request,
      meta,
      'error' in result
        ? formatZodError(result.error)
        : `This host does not support params ${result.unsupportedCritical.join(', ')}`
    )
  }
}
