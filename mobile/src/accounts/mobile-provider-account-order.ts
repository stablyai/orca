import * as z from 'zod'
import type { ProviderAccountOrder } from '../../../src/shared/agent-accounts/provider-account-order'
import { ProviderAccountOrderSchema } from '../../../src/shared/settings/provider-account-order-schema'
import { defineHostQuery } from '../query/host-query'
import { settingsSignal } from '../query/settings-query-signal'
import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../transport/rpc/rpc-operation-result-reader'

const readOrder = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'settings.mobile-provider-account-order',
    method: 'settings.get',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'provider-account-order',
      z.object({
        settings: z.object({
          experimentalAccountSwitching: z.boolean().optional(),
          providerAccountOrder: ProviderAccountOrderSchema.optional()
        })
      })
    )
  })
)

export const ACCOUNTS_HOST_TARGET = { exec: 'local' } as const
export const NO_ACCOUNT_ORDER_INPUT = {}

export const accountOrderQuery = defineHostQuery({
  family: 'settings.providerAccountOrder',
  // The standalone Accounts page has no host capability gate. Reread on focus for older hosts.
  staleTime: 0,
  refetchOnWindowFocus: true,
  signal: settingsSignal(['experimentalAccountSwitching', 'providerAccountOrder']),
  fetch: async (
    client,
    _target,
    _input: typeof NO_ACCOUNT_ORDER_INPUT
  ): Promise<ProviderAccountOrder> => {
    const reply = readOrder.interpret(await readOrder.request(client))
    return reply.accepted && reply.value.settings.experimentalAccountSwitching === true
      ? (reply.value.settings.providerAccountOrder ?? {})
      : {}
  }
})
