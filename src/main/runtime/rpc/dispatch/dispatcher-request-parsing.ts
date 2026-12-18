import { getCompiledSchema } from '../../../schema-validation/zod-schema-compilation'
import { managedAgentPolicy } from '../../../../shared/orca-profiles/managed-device-policy'
import { hasLaunchOverrides } from '../../../../shared/orca-profiles/managed-agent-launch'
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
  if (managedAgentPolicy && request.params && typeof request.params === 'object') {
    const params = request.params
    const launch =
      method.name === 'agent.launch' ||
      method.name === 'agent.launchReplay' ||
      method.name === 'agentSession.create' ||
      method.name === 'terminal.createAgentSession' ||
      method.name === 'terminal.ensureAgentSession' ||
      method.name === 'orchestration.workerStart' ||
      ((method.name === 'worktree.create' || method.name === 'folderWorkspace.create') &&
        ('startupAgent' in params || 'startupLaunchConfig' in params))
    const prepared =
      (method.name === 'terminal.create' || method.name === 'terminal.split') &&
      ('launchAgent' in params || 'launchConfig' in params || 'startupAgent' in params)
    const unrecognizedMode =
      'mode' in params ||
      ('permissionMode' in params && method.name !== 'orchestration.workerStart')
    if ((launch && (hasLaunchOverrides(params) || unrecognizedMode)) || prepared) {
      return {
        error: invalidArgumentResponse(
          request,
          meta,
          'Device policy requires a new host-planned agent launch without overrides.'
        )
      }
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
