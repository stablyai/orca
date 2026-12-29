export type RpcRequest = {
  id: string
  deviceToken?: string
  method: string
  params?: unknown
}

export type {
  RpcFailure,
  RpcResponse,
  RpcSuccess
} from '../../../../src/shared/remote-runtime/rpc/rpc-response-shape'
