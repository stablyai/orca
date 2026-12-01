import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../transport/rpc/rpc-operation-result-reader'
import * as z from 'zod'

/** The host owns retry keys; the caller echoes the inventory scope and decodes the snapshot. */
export const zcodeResetCreditConsume = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'accounts.zcode-reset-credit',
    method: 'accounts.consumeZcodeResetCredit',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('zcode-reset-credit', z.unknown())
  })
)

/** What the redeem sends with, named from the operation so no module names the raw port. */
export type MobileZcodeResetCreditRpcSender = Parameters<typeof zcodeResetCreditConsume.request>[0]
