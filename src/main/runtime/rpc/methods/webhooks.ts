import { SHARE_BY_BOT } from '../../../../shared/bots/sharing/bot-share-rpc-methods'
import {
  WebhookCallShow,
  WebhookCalls,
  WebhookCard,
  WebhookCheck,
  WebhookDelete,
  WebhookPause,
  WebhookReveal,
  WebhookRotate,
  WebhookSample,
  WebhookSecret,
  WebhooksList
} from '../../../../shared/rpc-contract/webhooks-params'
import { deleteAutomationRecordingCancelledWait } from '../../../bots/automations/bot-wait-cancel'
import type { WebhookHostService } from '../../../webhooks/webhook-host-service'
import { dropWebhookRule } from '../../../webhooks/webhook-hooks'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { defineMethod } from '../core'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

function webhooks(runtime: OrcaRuntimeService): WebhookHostService {
  const service = runtime.parts.commands.automations.getWebhooks()
  if (!service) {
    throw new Error('webhooks_unavailable')
  }
  return service
}

// No CLI command or agent tool calls reveal, rotate or secret: keys stay out of transcripts. Owner
// scope can still reach them, as it can everything on this host.
export const WEBHOOK_METHODS = [
  defineMethod({
    name: 'webhooks.list',
    permission: 'workspace',
    share: SHARE_BY_BOT,
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: WebhooksList,
    handler: async ({ botId }, { runtime }): Promise<RpcResultByMethod['webhooks.list']> => ({
      hooks: await webhooks(runtime).list(botId)
    })
  }),
  defineMethod({
    name: 'webhooks.card',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: WebhookCard,
    handler: async ({ hookId }, { runtime }): Promise<RpcResultByMethod['webhooks.card']> =>
      webhooks(runtime).card(hookId)
  }),
  defineMethod({
    name: 'webhooks.calls',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: WebhookCalls,
    handler: async ({ hookId }, { runtime }): Promise<RpcResultByMethod['webhooks.calls']> => ({
      calls: await webhooks(runtime).calls(hookId)
    })
  }),
  defineMethod({
    name: 'webhooks.call',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: WebhookCallShow,
    handler: async ({ hookId, callId }, { runtime }): Promise<RpcResultByMethod['webhooks.call']> =>
      webhooks(runtime).callText(hookId, callId)
  }),
  defineMethod({
    name: 'webhooks.check',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: WebhookCheck,
    handler: async (
      { hookId, filters },
      { runtime }
    ): Promise<RpcResultByMethod['webhooks.check']> => webhooks(runtime).check(hookId, filters)
  }),
  defineMethod({
    name: 'webhooks.sample',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: WebhookSample,
    handler: async (
      { hookId, operationId },
      { runtime }
    ): Promise<RpcResultByMethod['webhooks.sample']> =>
      webhooks(runtime).sample(hookId, operationId)
  }),
  defineMethod({
    name: 'webhooks.pause',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: WebhookPause,
    // One hook per automation, so pausing either is the same. pending: the cloud hasn't confirmed yet.
    handler: async (
      { hookId, paused },
      { runtime }
    ): Promise<RpcResultByMethod['webhooks.pause']> => {
      const automation = webhooks(runtime).automationOf(hookId)
      await runtime.parts.commands.automations.update(automation.id, { enabled: !paused })
      return { paused, pending: await webhooks(runtime).lifecyclePending(hookId) }
    }
  }),
  defineMethod({
    name: 'webhooks.delete',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: WebhookDelete,
    handler: async ({ hookId }, { runtime }): Promise<RpcResultByMethod['webhooks.delete']> => {
      // The cloud deletes the hook once nothing here lists its rule.
      await dropWebhookRule<Promise<unknown>>(webhooks(runtime).automationOf(hookId), {
        setTriggers: (id, on) => runtime.parts.commands.automations.update(id, { on }),
        remove: (id) => deleteAutomationRecordingCancelledWait(runtime, id, undefined)
      })
      return { removed: true, pending: await webhooks(runtime).lifecyclePending(hookId) }
    }
  }),
  defineMethod({
    name: 'webhooks.reveal',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: WebhookReveal,
    handler: async ({ hookId }, { runtime }): Promise<RpcResultByMethod['webhooks.reveal']> =>
      webhooks(runtime).reveal(hookId)
  }),
  defineMethod({
    name: 'webhooks.rotate',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: WebhookRotate,
    handler: async (
      { hookId, ...body },
      { runtime }
    ): Promise<RpcResultByMethod['webhooks.rotate']> => webhooks(runtime).rotate(hookId, body)
  }),
  defineMethod({
    name: 'webhooks.secret',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: WebhookSecret,
    handler: async (params, { runtime }): Promise<RpcResultByMethod['webhooks.secret']> =>
      webhooks(runtime).setSecret(params)
  })
]
