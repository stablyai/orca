import { useRef } from 'react'
import { TOOL_ADD_WRITE_ID_RUNTIME_CAPABILITY } from '../../../../src/shared/bot-runtime-capabilities'
import { isWriteUnconfirmed, readRememberedWrite } from '../../transport/rpc/remembered-write'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import { useRouteCapability } from '../../worktree/execution-hosts/use-route-capability'
import { sendBotCreate } from '../core/send-bot-create'

type SendToolAdd = (host: RpcClient, writeId: { clientWriteId?: string }) => Promise<RpcResponse>

/** Adds a tool or MCP server once after a lost reply; an older host refuses the write id, so it gets none. */
export function useToolAddSend() {
  const takesWriteId = useRouteCapability(TOOL_ADD_WRITE_ID_RUNTIME_CAPABILITY)
  // The write id of each add without an answer, by what the user entered.
  const unconfirmed = useRef(new Map<string, string>())
  /** `entered`: the user's own input. A name picked from the list changes once the lost add is on it. */
  return async (
    client: RpcClient,
    method: string,
    entered: string,
    send: SendToolAdd
  ): Promise<RpcResponse> => {
    const lostId = unconfirmed.current.get(entered)
    if (lostId) {
      const answer = await readRememberedWrite(client, method, lostId, {
        failWhenDisconnected: true
      })
      unconfirmed.current.delete(entered)
      if (answer) {
        return answer
      }
    }
    if (!takesWriteId) {
      return send(client, {})
    }
    let writeId = ''
    try {
      return await sendBotCreate(client, method, (host, clientWriteId) => {
        writeId = clientWriteId
        return send(host, { clientWriteId })
      })
    } catch (error) {
      if (isWriteUnconfirmed(error)) {
        unconfirmed.current.set(entered, writeId)
      }
      throw error
    }
  }
}
