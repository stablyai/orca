import type { RpcMethodName } from '#shared/rpc-contract/rpc-params-catalog.generated'
import { translate } from '../../../i18n/mobile-i18n'
import { lostWriteText } from '../../../query/offline-refusal'
import { refusedRpcMessageOrFallback } from '../../../transport/rpc/rpc-refusal-message'
import type { RpcResponse } from '../../../transport/rpc/rpc-wire-types'
import type { GitHubPrMutationStatus } from './github-pr-mutation-reply-schema'

export type GitHubPrMutationOutcome =
  | { ok: true; commentId?: number; queued?: boolean }
  | { ok: false; error: string; errorCode?: string; bodyNotSent?: boolean }

function requestFailedFallback(method: string): string {
  return translate('session.githubPrRpc.requestFailed', 'Request failed: {{method}}', { method })
}

export function unableToLoadPrDetailsMessage(): string {
  return translate(
    'sourceControl.reviewErrors.unableToLoadPrDetails',
    'Unable to load pull request details.'
  )
}

// PR mutations return error strings; project slug mutations return message objects. Preserve either host explanation.
function extractMutationError(error: unknown, method: string): string {
  if (typeof error === 'string') {
    return error
  }
  if (error && typeof error === 'object' && 'message' in error) {
    const message = error.message
    if (typeof message === 'string' && message.length > 0) {
      return message
    }
  }
  return requestFailedFallback(method)
}

export type GitHubPrSettleableOperation<Value> = {
  readonly operation: { readonly method: RpcMethodName }
  readonly interpret: (reply: RpcResponse) => Value
}

// Transport errors preserve even empty messages; in-band refusals use method fallback text. Never infer nondelivery or retry from a dropped reply.
export async function settleGithubPrMutation(
  mutation: GitHubPrSettleableOperation<GitHubPrMutationStatus>,
  send: () => Promise<RpcResponse>
): Promise<GitHubPrMutationOutcome> {
  const method = mutation.operation.method
  const fallback = requestFailedFallback(method)
  let reply: RpcResponse
  try {
    reply = await send()
  } catch (error) {
    return {
      ok: false,
      error: lostWriteText(error) ?? (error instanceof Error ? error.message : fallback)
    }
  }
  let status: GitHubPrMutationStatus
  try {
    status = mutation.interpret(reply)
  } catch (error) {
    return { ok: false, error: refusedRpcMessageOrFallback(error, fallback) }
  }
  if (!status.structured) {
    return { ok: true }
  }
  if (status.ok === true) {
    return { ok: true, commentId: status.commentId, queued: status.queued }
  }
  return {
    ok: false,
    error: extractMutationError(status.error, method),
    ...(status.errorCode !== undefined ? { errorCode: status.errorCode } : {}),
    bodyNotSent: status.bodyNotSent
  }
}

// Boolean-confirmation methods retain the legacy fallback for empty transport/refusal messages.
export async function settleGithubPrConfirmation(
  mutation: GitHubPrSettleableOperation<unknown>,
  send: () => Promise<RpcResponse>,
  unconfirmed: string
): Promise<GitHubPrMutationOutcome> {
  const fallback = requestFailedFallback(mutation.operation.method)
  let reply: RpcResponse
  try {
    reply = await send()
  } catch (error) {
    return {
      ok: false,
      error: lostWriteText(error) ?? refusedRpcMessageOrFallback(error, fallback)
    }
  }
  let confirmation: unknown
  try {
    confirmation = mutation.interpret(reply)
  } catch (error) {
    return { ok: false, error: refusedRpcMessageOrFallback(error, fallback) }
  }
  // Only true confirms success; undefined is unconfirmed.
  return confirmation === true ? { ok: true } : { ok: false, error: unconfirmed }
}
