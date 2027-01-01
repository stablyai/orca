import {
  OutboundWebhookDeleteParams,
  OutboundWebhookListParams,
  OutboundWebhookRegisterParams,
  OutboundWebhookTestParams,
  OutboundWebhookUpdateParams
} from '#shared/rpc-contract/outbound-webhooks/outbound-webhooks-params'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { defineMethod } from '../../core'

export const OUTBOUND_WEBHOOK_METHODS = [
  defineMethod({
    name: 'outboundWebhooks.register',
    permission: 'outbound-webhooks',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: OutboundWebhookRegisterParams,
    handler: async (
      params,
      { runtime, pairedDeviceId }
    ): Promise<RpcResultByMethod['outboundWebhooks.register']> =>
      runtime.parts.events.outboundWebhooks.register(params, pairedDeviceId ?? null)
  }),
  defineMethod({
    name: 'outboundWebhooks.list',
    permission: 'outbound-webhooks',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: OutboundWebhookListParams,
    handler: async (
      params,
      { runtime, pairedDeviceId }
    ): Promise<RpcResultByMethod['outboundWebhooks.list']> => ({
      webhooks: await runtime.parts.events.outboundWebhooks.list(
        params?.includeDisabled ?? true,
        pairedDeviceId ?? null
      )
    })
  }),
  defineMethod({
    name: 'outboundWebhooks.update',
    permission: 'outbound-webhooks',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: OutboundWebhookUpdateParams,
    handler: async (
      params,
      { runtime, pairedDeviceId }
    ): Promise<RpcResultByMethod['outboundWebhooks.update']> =>
      runtime.parts.events.outboundWebhooks.update(params, pairedDeviceId ?? null)
  }),
  defineMethod({
    name: 'outboundWebhooks.delete',
    permission: 'outbound-webhooks',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: OutboundWebhookDeleteParams,
    handler: async (
      { id },
      { runtime, pairedDeviceId }
    ): Promise<RpcResultByMethod['outboundWebhooks.delete']> => ({
      deleted: await runtime.parts.events.outboundWebhooks.delete(id, pairedDeviceId ?? null)
    })
  }),
  defineMethod({
    name: 'outboundWebhooks.test',
    permission: 'outbound-webhooks',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: OutboundWebhookTestParams,
    handler: async (
      { id },
      { runtime, pairedDeviceId }
    ): Promise<RpcResultByMethod['outboundWebhooks.test']> =>
      runtime.parts.events.outboundWebhooks.test(id, pairedDeviceId ?? null)
  })
]
