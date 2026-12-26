import * as z from 'zod'
import type { ProviderAccountOrder } from '../../../src/shared/agent-accounts/provider-account-order'
import { ProviderAccountOrderSchema } from '../../../src/shared/settings/provider-account-order-schema'
import { defineHostQuery } from '../query/host-query'
import { connectionHostSettingsRead } from '../query/host-settings-query'
import { settingsSignal } from '../query/settings-query-signal'
import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../transport/rpc/rpc-operation-result-reader'

const rawReadOrder = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'settings.mobile-provider-account-order',
    method: 'settings.get',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'provider-account-order',
      z.object({
        settings: z.object({
          // COMPAT: older hosts report null or { acceptedAt }; accept any wire shape and check boolean below.
          automaticAccountSwitching: z.unknown().optional(),
          // COMPAT: older hosts explicitly report false when the retired experiment is off.
          experimentalAccountSwitching: z.boolean().optional(),
          providerAccountOrder: ProviderAccountOrderSchema.optional()
        })
      })
    )
  })
)
const readOrder = connectionHostSettingsRead(rawReadOrder, 'in-flight')

export const ACCOUNTS_HOST_TARGET = { exec: 'local' } as const
export const NO_ACCOUNT_ORDER_INPUT = {}

export const accountOrderQuery = defineHostQuery({
  family: 'settings.providerAccountOrder',
  staleTime: 0,
  refetchOnWindowFocus: true,
  signal: settingsSignal([
    'automaticAccountSwitching',
    'experimentalAccountSwitching',
    'providerAccountOrder'
  ]),
  fetch: async (
    client,
    _target,
    _input: typeof NO_ACCOUNT_ORDER_INPUT
  ): Promise<ProviderAccountOrder> => {
    const reply = readOrder.interpret(await readOrder.request(client))
    return reply.accepted &&
      (typeof reply.value.settings.automaticAccountSwitching === 'boolean' ||
        reply.value.settings.experimentalAccountSwitching !== false)
      ? (reply.value.settings.providerAccountOrder ?? {})
      : {}
  }
})
