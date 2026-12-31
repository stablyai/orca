import { describeLoadError } from '../../components/feedback/load-error-description'
import { translate } from '../../i18n/mobile-i18n'
import { hostRpcErrorText } from '../../transport/rpc/rpc-refusal-message'
import { RpcRefusedError } from '../../transport/rpc/rpc-refused-error'
import { botToolAddressRefusalText } from '#shared/bot-tool-sign-in'
import { botFailureText, readBotFailure, type BotFailure } from '#shared/bots/core/bot-failure-copy'

/** A bot failure the host sent by code, in the phone's language; null when it sent none. */
export function botFailureMessage(error: unknown): string | null {
  const failure = refusalBotFailure(error)
  return failure ? botFailureText(failure, translate) : null
}

/** What went wrong in plain words: the host's reason where it gave one. */
export function botErrorText(error: unknown): string {
  return botFailureMessage(error) ?? describeLoadError(error, translate).message
}

/** Why the host refused a bot tool or MCP server change, in the phone's language when it sent a code. */
export function toolChangeErrorText(error: unknown): string {
  return (
    botFailureMessage(error) ??
    (error instanceof RpcRefusedError ? botToolAddressRefusalText(error.data, translate) : null) ??
    hostRpcErrorText(error, translate)
  )
}

function refusalBotFailure(error: unknown): BotFailure | null {
  const data = error instanceof RpcRefusedError ? error.data : undefined
  return readBotFailure(
    typeof data === 'object' && data !== null && 'botFailure' in data ? data.botFailure : undefined
  )
}

export const botFailureCode = (error: unknown): BotFailure['code'] | undefined =>
  refusalBotFailure(error)?.code

/** The server a group add refused for running an older Orca; its computer updates it. */
export function botFailureOutdatedPeer(error: unknown): string | null {
  const failure = refusalBotFailure(error)
  const host = failure?.code === 'groupPeerTooOld' ? failure.params?.host : undefined
  return typeof host === 'string' && host ? host : null
}
