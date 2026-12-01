import * as z from 'zod'
import type { ProviderAccountOrder } from '../../../src/shared/agent-accounts/provider-account-order'
import { ProviderAccountOrderSchema } from '../../../src/shared/settings/provider-account-order-schema'
import { defineHostQuery } from '../query/host-query'
import { hostQueryKey } from '../query/host-query-key'
import { settingsSignal } from '../query/settings-change-signal'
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
        settings: z.object({ providerAccountOrder: ProviderAccountOrderSchema.optional() })
      })
    )
  })
)

export const ACCOUNTS_HOST_TARGET = { exec: 'local' } as const
export const NO_ACCOUNT_ORDER_INPUT = {}

export const accountOrderQuery = defineHostQuery({
  family: 'settings.providerAccountOrder',
  staleTime: 0,
  refetchOnWindowFocus: true,
  signal: settingsSignal(['providerAccountOrder']),
  persist: { version: 1, dataSchema: ProviderAccountOrderSchema },
  fetch: async (
    client,
    _target,
    _input: typeof NO_ACCOUNT_ORDER_INPUT,
    previous: ProviderAccountOrder | undefined
  ) => {
    const reply = readOrder.interpret(await readOrder.request(client))
    return reply.accepted ? (reply.value.settings.providerAccountOrder ?? {}) : (previous ?? {})
  }
})

export function accountOrderKey(hostId: string) {
  return hostQueryKey(
    hostId,
    accountOrderQuery.family,
    ACCOUNTS_HOST_TARGET,
    NO_ACCOUNT_ORDER_INPUT
  )
}
