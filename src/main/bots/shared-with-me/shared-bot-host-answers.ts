// What a shared agent's host answers the window, as the window reads it: the host's own answer named
// for the host it asked, or why the host gave none.
import { SHARED_BOT_HOST_ERRORS } from '#shared/bots/shared-with-me/shared-bot-hosts'
import type { BotOwnerLeft } from '#shared/bots/sharing/bot-share-role'
import type { RuntimeRpcResponse } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RpcResponse } from '#shared/remote-runtime/rpc/rpc-response-shape'
import type { translateMain as TranslateMain } from '../../i18n/main-i18n'
import type { SharedBotHostEntry } from './shared-bot-host-store'

// The window's, set by it: a server loads no catalogs, so it answers in English.
let translator: typeof TranslateMain | null = null
export function setSharedBotAnswerTranslator(translate: typeof TranslateMain): void {
  translator = translate
}
export const translateMain: typeof TranslateMain = (key, english, values) =>
  translator?.(key, english, values) ??
  english.replace(/\{\{(\w+)\}\}/g, (said, name: string) => String(values?.[name] ?? said))

export const sharedBotFailure = (
  id: string,
  code: string,
  message: string
): RuntimeRpcResponse<unknown> => ({ id, ok: false, error: { code, message } })

/** The host's own answer, named for the host the window asked. */
export function sharedBotAnswer(
  entry: Pick<SharedBotHostEntry, 'environmentId'>,
  response: RpcResponse
): RuntimeRpcResponse<unknown> {
  return response.ok
    ? { ...response, _meta: { runtimeId: response._meta?.runtimeId ?? entry.environmentId } }
    : response
}

/** A call the host wasn't reached for, and nothing was held for. */
export function sharedBotOffline(
  entry: SharedBotHostEntry,
  method = 'agentSession.send'
): RuntimeRpcResponse<unknown> {
  return sharedBotFailure(
    method,
    SHARED_BOT_HOST_ERRORS.offline,
    translateMain('bots.sharedAgents.ownerOffline', '{{ownerName}}’s computer is offline', {
      ownerName: entry.ownerName
    })
  )
}

/** A call to a host whose share ended: never offline, and never an unknown host. */
export function sharedBotUnshared(
  method: string,
  ownerLeft?: BotOwnerLeft
): RuntimeRpcResponse<unknown> {
  return sharedBotFailure(
    method,
    SHARED_BOT_HOST_ERRORS.unshared,
    ownerLeft
      ? translateMain(
          'bots.sharedAgents.ownerLeft',
          '{{owner}} is no longer on {{team}}, so {{bot}} is no longer shared.',
          ownerLeft
        )
      : translateMain('bots.sharedAgents.unshared', 'This agent is no longer shared.')
  )
}
