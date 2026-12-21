// The card and the Webhooks row read and change hooks only through the bot's execution host.
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  WEBHOOK_ERROR_CODES,
  type WebhookCallRow,
  type WebhookCardParams,
  type WebhookCallsParams,
  type WebhookDeleteParams,
  type WebhookKey,
  type WebhookPauseParams,
  type WebhookRevealParams,
  type WebhookRotateParams,
  type WebhookSampleParams,
  type WebhookSecretParams,
  type WebhooksListParams,
  type WebhookSummary
} from '../../../../../shared/rpc-contract/webhooks-params'

type WebhookMethods = {
  'webhooks.card': [WebhookCardParams, WebhookSummary]
  'webhooks.list': [WebhooksListParams, { hooks: WebhookSummary[] }]
  'webhooks.calls': [WebhookCallsParams, { calls: WebhookCallRow[] }]
  'webhooks.reveal': [WebhookRevealParams, WebhookKey]
  'webhooks.rotate': [WebhookRotateParams, { cancelledCalls: number }]
  'webhooks.secret': [WebhookSecretParams, { secret?: string }]
  'webhooks.sample': [WebhookSampleParams, { callId: string }]
  'webhooks.pause': [WebhookPauseParams, { paused: boolean; pending: boolean }]
  'webhooks.delete': [WebhookDeleteParams, { removed: boolean; pending: boolean }]
}

export type WebhookMethod = keyof WebhookMethods

type Transport = <M extends WebhookMethod>(
  target: RuntimeClientTarget,
  method: M,
  params: WebhookMethods[M][0]
) => Promise<WebhookMethods[M][1]>

const runtimeTransport: Transport = (target, method, params) =>
  callRuntimeRpc(target, method, params)

let transport: Transport = runtimeTransport

export function callWebhookHost<M extends WebhookMethod>(
  target: RuntimeClientTarget,
  method: M,
  params: WebhookMethods[M][0]
): Promise<WebhookMethods[M][1]> {
  return transport(target, method, params)
}

/** Tests and fixture screenshots answer in place of the host; null restores it. */
export function setWebhookHostTransportForTests(next: Transport | null): void {
  transport = next ?? runtimeTransport
}

export type WebhookErrorCode = (typeof WEBHOOK_ERROR_CODES)[number] | 'failed'

const OFFLINE_RPC_CODES = new Set([
  'host_offline',
  'remote_runtime_unavailable',
  'runtime_unavailable',
  'environment_not_found',
  'timeout'
])

/** Why a webhooks.* call failed, in the host's codes; a host without the methods needs an update. */
export function webhookErrorCode(error: unknown): WebhookErrorCode {
  if (!(error instanceof RuntimeRpcCallError)) {
    return 'failed'
  }
  if (error.code === 'method_not_found') {
    return 'host_needs_update'
  }
  if (OFFLINE_RPC_CODES.has(error.code)) {
    return 'host_offline'
  }
  const byCode = WEBHOOK_ERROR_CODES.find((code) => code === error.code)
  if (byCode) {
    return byCode
  }
  // Older hosts wrap plain Error('webhook_not_found' | 'webhooks_unavailable') as runtime_error.
  if (error.code === 'runtime_error') {
    const byMessage = WEBHOOK_ERROR_CODES.find((code) => code === error.message)
    if (byMessage) {
      return byMessage
    }
  }
  return 'failed'
}

/** One id per owner click, so a retried rotate or secret change isn't applied twice. */
export function newWebhookOperationId(): string {
  return createBrowserUuid()
}
