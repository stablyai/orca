// How every `orca gmail|calendar|contacts|drive|docs|sheets` command calls the host: as the bot run its
// token names (none: the owner), from the chat it runs in, as the account named, and never with a
// request too large for a paired server.
import {
  readInjectedAgentSessionId,
  readInjectedBotToken
} from '#shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { PAIRED_REQUEST_PARAMS_MAX_BYTES } from '#shared/remote-runtime/paired-request-budget'
import type { HandlerContext } from '../dispatch/dispatch'
import { getPresentNonBlankStringFlag, getPresentStringFlag } from '../arguments/flags'
import { RuntimeClientError } from '../runtime/connection/types'
import { mapWithConcurrencyUntilFailure } from '#shared/concurrency/map-with-concurrency'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RpcSendParams } from '#shared/rpc-contract/rpc-send-params'
import type { TypedReplyMethod } from '#shared/rpc-contract/rpc-typed-call'

// Two hide some of a paired server's round trips; more would keep its main thread busy back to back.
const DOWNLOAD_PARTS_AT_ONCE = 2

/** The bot run's token, the chat it runs from and the account named; every Google command sends them. */
export function googleCallParams(flags: HandlerContext['flags']) {
  const botToken = readInjectedBotToken()
  const callerSessionId = readInjectedAgentSessionId()
  // A named account must not silently become the default one: an empty --account is an error.
  const account = getPresentStringFlag(flags, 'account')
  return {
    ...(botToken ? { botToken } : {}),
    ...(callerSessionId ? { callerSessionId } : {}),
    ...(account ? { account } : {})
  }
}

/** A blank --calendar must fail: the host reads a missing one as the owner's primary calendar. */
export function calendarTarget(flags: HandlerContext['flags']): { calendar?: string } {
  const calendar = getPresentNonBlankStringFlag(flags, 'calendar')
  return calendar === undefined ? {} : { calendar }
}

type GoogleMethod = Extract<TypedReplyMethod, `google.${string}`>

/** Pass `Record<string, unknown>` as `Params` where only the host checks what was typed. */
export async function callGoogle<Method extends GoogleMethod, Params = RpcSendParams<Method>>(
  client: HandlerContext['client'],
  method: Method,
  params: NoInfer<Params>
) {
  const size = Buffer.byteLength(JSON.stringify(params))
  if (size > PAIRED_REQUEST_PARAMS_MAX_BYTES) {
    throw new RuntimeClientError(
      'invalid_argument',
      `That is ${Math.ceil(size / 1024)} KB to send; Orca sends up to ${Math.floor(PAIRED_REQUEST_PARAMS_MAX_BYTES / 1024)} KB at once. Split it into smaller parts.`
    )
  }
  return client.call<RpcResultByMethod[Method]>(method, params)
}

/** A file the host downloaded: its details as `reply`'s result, and its bytes as base64. A host that
 *  predates parts ignores the request for them and answers with the bytes. */
export async function downloadFromGoogle<
  Method extends 'google.gmail.attachment' | 'google.drive.download'
>(
  client: HandlerContext['client'],
  method: Method,
  params: Omit<RpcSendParams<Method>, 'inParts'>
) {
  const reply = await callGoogle<Method, Record<string, unknown>>(client, method, {
    ...params,
    inParts: true
  })
  const { result } = reply
  if ('data' in result) {
    const { data, ...file } = result
    return { reply: { ...reply, result: file }, data }
  }
  const { downloadId, partCount, ...file } = result
  const parts = await mapWithConcurrencyUntilFailure(
    Array.from({ length: partCount }, (_, part) => part),
    DOWNLOAD_PARTS_AT_ONCE,
    async (part) => (await client.call('google.readDownload', { downloadId, part })).result.data
  )
  return { reply: { ...reply, result: file }, data: parts.join('') }
}
