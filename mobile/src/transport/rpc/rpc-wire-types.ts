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
} from '#shared/remote-runtime/rpc/rpc-response-shape'
