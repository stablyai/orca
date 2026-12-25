import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../transport/rpc/rpc-operation-result-reader'
import { phoneBotReply } from './core/host-bots-operations'

export const botHomeRotationSet = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bots.homeRotation.set',
    method: 'bots.homeRotation.set',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('bot-home-rotation-updated', phoneBotReply)
  })
)
