// Name provider transport failures a coordinator would otherwise read as "couldn't finish": the
// words are Codex's own (its CLI and the gateways it talks to), matched on the saved detail.

export type ChatProviderErrorCode =
  | 'provider_stream_disconnected'
  | 'provider_gateway_owner_unavailable'

const GATEWAY_OWNER_UNAVAILABLE = /previous response owner account is unavailable/i
const STREAM_DISCONNECTED =
  /stream disconnected before completion|websocket closed before response\.completed/i

/** Null for every other failure, which keeps its own words. */
export function classifyChatProviderError(error: {
  text: string
  detail?: string
}): ChatProviderErrorCode | null {
  const words = `${error.text}\n${error.detail ?? ''}`
  if (GATEWAY_OWNER_UNAVAILABLE.test(words)) {
    return 'provider_gateway_owner_unavailable'
  }
  return STREAM_DISCONNECTED.test(words) ? 'provider_stream_disconnected' : null
}

/** The line coordinator mail adds under the error, with the step that fits it. */
export function describeChatProviderError(code: ChatProviderErrorCode, dispatchId: string): string {
  const retry = `orchestration send --to dispatch:${dispatchId} --subject "Retry" --body "..."`
  return code === 'provider_gateway_owner_unavailable'
    ? `Provider error: ${code}. A gateway between the agent and its provider could not reach the account that owns this conversation's previous response. That comes from the gateway, not Orca, and the conversation is unchanged. Retry later with \`${retry}\`, or wait until the gateway has that account again.`
    : `Provider error: ${code}. The provider's response stream closed before the response completed, after the agent's own retries. The conversation is unchanged; to retry the turn: \`${retry}\`.`
}
