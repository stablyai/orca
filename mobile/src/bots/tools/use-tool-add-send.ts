import { TOOL_ADD_WRITE_ID_RUNTIME_CAPABILITY } from '../../../../src/shared/bot-runtime-capabilities'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import { useRouteCapability } from '../../worktree/execution-hosts/use-route-capability'
import { sendBotCreate } from '../core/send-bot-create'

type SendToolAdd = (host: RpcClient, writeId: { clientWriteId?: string }) => Promise<RpcResponse>

/** Adds a tool or MCP server once after a lost reply; an older host refuses the write id, so it gets none. */
export function useToolAddSend() {
  const takesWriteId = useRouteCapability(TOOL_ADD_WRITE_ID_RUNTIME_CAPABILITY)
  return (client: RpcClient, method: string, send: SendToolAdd): Promise<RpcResponse> =>
    takesWriteId
      ? sendBotCreate(client, method, (host, clientWriteId) => send(host, { clientWriteId }))
      : send(client, {})
}
