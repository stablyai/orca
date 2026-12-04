// Name provider transport failures a coordinator would otherwise read as "couldn't finish": the
// words are Codex's own (its CLI and the gateways it talks to), matched only on the provider's
// detail on the failed turn's own typed response failure, never on Orca's sentence or on a
// related rejection's text.

export type ChatProviderErrorCode =
  | 'provider_stream_disconnected'
  | 'provider_gateway_owner_unavailable'

const GATEWAY_OWNER_UNAVAILABLE = /previous response owner account is unavailable/i
const STREAM_DISCONNECTED =
  /stream disconnected before completion|websocket closed before response\.completed/i

/** Null for every other failure, which keeps its own words. */
export function classifyChatProviderError(error: {
  detail?: string
  kind?: string
}): ChatProviderErrorCode | null {
  if (error.kind !== 'providerResponseFailed' || !error.detail?.trim()) {
    return null
  }
  if (GATEWAY_OWNER_UNAVAILABLE.test(error.detail)) {
    return 'provider_gateway_owner_unavailable'
  }
  return STREAM_DISCONNECTED.test(error.detail) ? 'provider_stream_disconnected' : null
}

/** The line coordinator mail adds under the error: what failed, then its one next step. The turn
 *  may have done part of its work first, so a retry sends only what is left. */
export function describeChatProviderError(code: ChatProviderErrorCode, dispatchId: string): string {
  const read = `the turn already did with your Orca CLI's \`orchestration worker-read --dispatch ${dispatchId}\``
  const send = `send only what is left with \`orchestration send --to dispatch:${dispatchId} --subject "Retry" --body "..."\`.`
  return code === 'provider_gateway_owner_unavailable'
    ? `Provider error: ${code}. The gateway can't reach the account that owns this conversation's last response. Read what ${read}; later, ${send}`
    : `Provider error: ${code}. The provider's stream closed before the response finished. To retry, read what ${read}, then ${send}`
}
