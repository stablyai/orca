// What a page's call to a shared agent answers when the phone can't take it to the host live.
import { SHARED_BOT_HOST_ERRORS } from '#shared/bots/shared-with-me/shared-bot-hosts'
import { readBotTeamPausedRefusal, type BotOwnerLeft } from '#shared/bots/sharing/bot-share-role'
import type { RpcFailure, RpcResponse } from '#shared/remote-runtime/rpc/rpc-response-shape'
import { sharedBotHeldRefusal } from '#shared/bots/shared-with-me/shared-bot-held-routing'
import { translate } from '../../i18n/mobile-i18n'
import type { HoldResult } from './phone-shared-agent-held'
import type { PhoneSharedAgent } from './phone-shared-agent-store'

const failure = (method: string, code: string, message: string): RpcFailure => ({
  id: method,
  ok: false,
  error: { code, message }
})

export function sharedAgentOffline(entry: PhoneSharedAgent, method: string): RpcFailure {
  return failure(
    method,
    SHARED_BOT_HOST_ERRORS.offline,
    translate('bots.sharedAgents.ownerOffline', '{{ownerName}}’s computer is offline', {
      ownerName: entry.ownerName
    })
  )
}

/** A call to an agent that is no longer shared: never offline. */
export function sharedAgentUnshared(method: string, ownerLeft?: BotOwnerLeft): RpcFailure {
  return failure(method, SHARED_BOT_HOST_ERRORS.unshared, sharedAgentUnsharedText(ownerLeft))
}

export function sharedAgentUnsharedText(ownerLeft?: BotOwnerLeft): string {
  return ownerLeft
    ? translate(
        'bots.sharedAgents.ownerLeft',
        '{{owner}} is no longer on {{team}}, so {{bot}} is no longer shared.',
        ownerLeft
      )
    : translate('bots.sharedAgents.unshared', 'This agent is no longer shared.')
}

export function sharedAgentOwnerLeavingText(t: typeof translate, ownerLeft: BotOwnerLeft): string {
  return t(
    'bots.sharedAgents.ownerLeftPaused',
    "{{owner}} is no longer on {{team}}, so you can't use {{bot}} right now.",
    ownerLeft
  )
}

/** The host's answer; one refused because the owner left the team says so in this phone's language. */
export function sharedAgentAnswer(response: RpcResponse): RpcResponse {
  const ownerLeft = response.ok
    ? undefined
    : readBotTeamPausedRefusal(response.error.data)?.ownerLeft
  return ownerLeft && !response.ok
    ? {
        ...response,
        error: {
          ...response.error,
          message: sharedAgentOwnerLeavingText(translate, ownerLeft)
        }
      }
    : response
}

/** A call the phone failed to take to the host at all. */
export function sharedAgentCallFailed(method: string): RpcFailure {
  return failure(
    method,
    SHARED_BOT_HOST_ERRORS.failed,
    translate('bots.sharedAgents.notSent', 'Not sent; try again.')
  )
}

/** A send the phone tried to hold: why it isn't sent now, including when it waits. */
export function heldSendFailure(entry: PhoneSharedAgent, result: HoldResult): RpcFailure {
  const refusal = sharedBotHeldRefusal(result, entry.ownerName)
  return refusal
    ? failure('agentSession.send', ...refusal)
    : sharedAgentOffline(entry, 'agentSession.send')
}
