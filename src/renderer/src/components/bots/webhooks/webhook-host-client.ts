// The card and the Webhooks row read and change hooks only through the bot's execution host.
import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { WEBHOOK_ERROR_CODES } from '../../../../../shared/rpc-contract/webhooks-params'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RpcSendParams } from '#shared/rpc-contract/rpc-send-params'
import type { TypedReplyMethod } from '#shared/rpc-contract/rpc-typed-call'

export type WebhookMethod = Exclude<
  Extract<TypedReplyMethod, `webhooks.${string}`>,
  'webhooks.call' | 'webhooks.check'
>

type Transport = <Method extends WebhookMethod>(
  target: RuntimeClientTarget,
  method: Method,
  params: NonNullable<RpcSendParams<Method>>
) => Promise<RpcResultByMethod[Method]>

const runtimeTransport: Transport = (target, method, params) =>
  callRuntimeRpc<RpcResultByMethod[typeof method]>(target, method, params)

let transport: Transport = runtimeTransport

export function callWebhookHost<Method extends WebhookMethod>(
  target: RuntimeClientTarget,
  method: Method,
  params: NonNullable<RpcSendParams<Method>>
): Promise<RpcResultByMethod[Method]> {
  return transport(target, method, params)
}

/** Tests and fixture screenshots answer in place of the host; null restores it. */
export function setWebhookHostTransportForTests(next: Transport | null): void {
  transport = next ?? runtimeTransport
}

/** `webhook_gone_or_not_shared`: a teammate's host answers both alike, so neither is claimed. */
export type WebhookErrorCode =
  | (typeof WEBHOOK_ERROR_CODES)[number]
  | 'webhook_gone_or_not_shared'
  | 'failed'

/** Why a webhooks.* call failed, in the host's codes; a host without the methods needs an update. */
export function webhookErrorCode(error: unknown): WebhookErrorCode {
  if (isMethodMissing(error, HOSTS_BEFORE.v1_4_265)) {
    return 'host_needs_update'
  }
  if (!(error instanceof RuntimeRpcCallError)) {
    return 'failed'
  }
  // Only the host's teammate guard refuses with this code.
  if (error.code === 'not_found') {
    return 'webhook_gone_or_not_shared'
  }
  // The host sends its code as the message of a runtime_error.
  return (
    WEBHOOK_ERROR_CODES.find((code) => code === error.code || code === error.message) ?? 'failed'
  )
}

/** Whether the host or cloud lacks webhooks. Only the reply's own code says so: a failed cloud
 *  request sends `webhooks_unavailable` as a message, and the next one may succeed. */
export function webhooksUnsupported(error: unknown): boolean {
  return (
    isMethodMissing(error, HOSTS_BEFORE.v1_4_265) ||
    (error instanceof RuntimeRpcCallError &&
      (error.code === 'host_needs_update' || error.code === 'webhooks_unavailable'))
  )
}

/** One id per owner click, so a retried rotate or secret change isn't applied twice. */
export function newWebhookOperationId(): string {
  return createBrowserUuid()
}
