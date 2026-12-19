import * as z from 'zod'
import type { ProviderAccountOrder } from '../../../src/shared/agent-accounts/provider-account-order'
import { ProviderAccountOrderSchema } from '../../../src/shared/settings/provider-account-order-schema'
import {
  normalizePausedAccounts,
  type PausedAccounts
} from '../../../src/shared/settings/paused-accounts'
import { hostAcceptsSettingWrite } from '../../../src/shared/settings/host-owned-settings'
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
        settings: z.looseObject({
          // COMPAT: older hosts report null or { acceptedAt }; accept any wire shape and check boolean below.
          automaticAccountSwitching: z.unknown().optional(),
          // COMPAT: older hosts explicitly report false when the retired experiment is off.
          experimentalAccountSwitching: z.boolean().optional(),
          providerAccountOrder: ProviderAccountOrderSchema.optional(),
          pausedAccounts: z.unknown().optional()
        })
      })
    )
  })
)
const readOrder = connectionHostSettingsRead(rawReadOrder, 'in-flight')

/** The host's saved account order and the switching state the desktop shows beside it, read-only here but the order. */
export type AccountOrderState = {
  order: ProviderAccountOrder
  /** Null when the host predates the setting. */
  automaticSwitching: boolean | null
  paused: PausedAccounts
  /** The host takes a phone's settings.update of providerAccountOrder. */
  orderWritable: boolean
}

const NO_ORDER_STATE: AccountOrderState = {
  order: {},
  automaticSwitching: null,
  paused: {},
  orderWritable: false
}

export const ACCOUNTS_HOST_TARGET = { exec: 'local' } as const
export const NO_ACCOUNT_ORDER_INPUT = {}

export const accountOrderQuery = defineHostQuery({
  family: 'settings.providerAccountOrder',
  staleTime: 0,
  refetchOnWindowFocus: true,
  signal: settingsSignal([
    'automaticAccountSwitching',
    'experimentalAccountSwitching',
    'providerAccountOrder',
    'pausedAccounts'
  ]),
  fetch: async (
    client,
    _target,
    _input: typeof NO_ACCOUNT_ORDER_INPUT
  ): Promise<AccountOrderState> => {
    const reply = readOrder.interpret(await readOrder.request(client))
    if (!reply.accepted) {
      return NO_ORDER_STATE
    }
    const settings = reply.value.settings
    const switching = settings.automaticAccountSwitching
    const ordered =
      typeof switching === 'boolean' || settings.experimentalAccountSwitching !== false
    return {
      order: ordered ? (settings.providerAccountOrder ?? {}) : {},
      automaticSwitching: typeof switching === 'boolean' ? switching : null,
      paused: normalizePausedAccounts(settings.pausedAccounts),
      orderWritable: ordered && hostAcceptsSettingWrite(settings, 'providerAccountOrder')
    }
  }
})
