import * as z from 'zod'
import { botFailureMessage } from '../core/bot-failure-message'
import { isRpcDeliveryUnknown } from '../../transport/rpc/rpc-delivery-ambiguity'
import { RpcRefusedError } from '../../transport/rpc/rpc-refused-error'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'
import type { BotItemWriteOutcome } from './bot-item-operations'

const itemEdit = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bots.items.owner.edit',
    method: 'bots.items.owner.edit',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('bot-item-edited', z.unknown())
  })
)

export async function editBotItemTitle(
  client: RpcClient,
  uid: string,
  title: string,
  expectedVersion: number
): Promise<BotItemWriteOutcome> {
  let reply: RpcResponse
  try {
    reply = await itemEdit.request(
      client,
      { item: uid, title, expectedVersion },
      { failWhenDisconnected: true }
    )
  } catch (error) {
    return isRpcDeliveryUnknown(error) ? { kind: 'unknown' } : { kind: 'not-sent' }
  }
  try {
    itemEdit.interpret(reply)
    return { kind: 'done', result: reply }
  } catch (error) {
    const refused = error instanceof Error ? error : new Error(String(error))
    return {
      kind: 'refused',
      message: botFailureMessage(refused) ?? refused.message,
      ...(refused instanceof RpcRefusedError ? { code: refused.code } : {})
    }
  }
}
