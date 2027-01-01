import type { Bot } from '#shared/bot-types'
import type { BotConnectors } from '#shared/bot-event-sources'
import { orcaCloudNeedsSignIn } from '#shared/bots/hosts/host-orca-sign-in'
import type { RuntimeRpcSuccess } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RpcSendParams } from '#shared/rpc-contract/rpc-send-params'
import type { ParamsThen, TypedReplyMethod } from '#shared/rpc-contract/rpc-typed-call'
import { foldSearchText } from '#shared/locale-lowercase-index'
import type { HandlerContext } from '../dispatch/dispatch'
import { RuntimeClientError } from '../runtime/connection/types'

type BotMethod = Extract<TypedReplyMethod, `bots.${string}`>

/** Pass `Record<string, unknown>` as `Params` where only the host checks what was typed. */
export function callBots<Method extends BotMethod, Params = RpcSendParams<Method>>(
  client: HandlerContext['client'],
  method: Method,
  ...rest: ParamsThen<NoInfer<Params>>
): Promise<RuntimeRpcSuccess<RpcResultByMethod[Method]>>
export function callBots<Method extends BotMethod>(
  client: HandlerContext['client'],
  method: Method,
  params?: unknown
) {
  // An absent params key, not `undefined`, keeps a params-less method's request shape.
  return params === undefined
    ? client.call<RpcResultByMethod[Method]>(method)
    : client.call<RpcResultByMethod[Method]>(method, params)
}

/** The bot, with what its host's Orca Cloud takes. */
type HostBot = Bot &
  Pick<
    BotConnectors,
    | 'webhooks'
    | 'cloudSignedOut'
    | 'signInServer'
    | 'githubEvents2'
    | 'githubWorkflows'
    | 'githubCiFinished'
    | 'teamsEvents'
  > & {
    threadReplies: boolean | undefined
  }

/** The bot named by id or name (any case), with what its host's Orca Cloud takes. */
export async function findBot(
  client: HandlerContext['client'],
  selector: string
): Promise<HostBot> {
  const { result } = await callBots(client, 'bots.list')
  const key = selector.toLowerCase()
  const typed =
    result.bots.find((entry) => entry.id === selector) ??
    result.bots.find((entry) => entry.name.toLowerCase() === key)
  const foldedKey = foldSearchText(selector)
  const folded = typed
    ? []
    : result.bots.filter((entry) => foldSearchText(entry.name) === foldedKey)
  // Writes use this lookup, so two names that fold alike are refused, never guessed.
  const bot = typed ?? (folded.length === 1 ? folded[0] : undefined)
  if (!bot) {
    throw new RuntimeClientError('invalid_argument', `No bot named ${selector}`)
  }
  return {
    ...bot,
    webhooks: result.webhooks,
    threadReplies: result.threadReplies,
    githubEvents2: result.githubEvents2 === true,
    githubWorkflows: result.githubWorkflows === true,
    githubCiFinished: result.githubCiFinished === true,
    teamsEvents: result.teamsEvents === true,
    cloudSignedOut: orcaCloudNeedsSignIn(result.connectorStatus),
    ...(result.signInServer !== undefined ? { signInServer: result.signInServer } : {})
  }
}
