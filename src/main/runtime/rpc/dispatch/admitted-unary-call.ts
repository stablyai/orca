import type { RpcMethod, RpcRequest } from '../core'
import type { OrchestrationEntryCaller } from '../../orchestration/addressing/orchestration-caller-identity'

export type AdmittedUnaryCall = {
  request: RpcRequest
  method: RpcMethod
  params: unknown
  caller: OrchestrationEntryCaller | undefined
}
