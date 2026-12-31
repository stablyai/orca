import { SHARE_BY_BOT } from '#shared/bots/sharing/bot-share-rpc-methods'
// bots.tools.signIn.*: Orca's own sign-in to a bot's app, run on the bot's host for the device that
// asks. The app returns to this host's listener (a routed page) or the device pastes the returned
// query; only that device may wait on, finish or cancel it, and the bot itself never signs in.
import type { BotToolSignInAttemptView } from '#shared/bot-tool-sign-in'
import {
  BotToolSignInFinish,
  BotToolSignInFlow,
  BotToolSignInStart,
  BotToolSignInWait
} from '#shared/rpc-contract/bots-tools-params'
import { botHomeFolder } from '../../../../../bots/workspaces/bot-home'
import { botOfCaller } from '../../../../../bots/access/bot-of-caller'
import { BotToolSignInError } from '../../../../../bots/tool-oauth/bot-tool-oauth'
import {
  botToolSignInMessage,
  ownedSignInKey
} from '../../../../../bots/tool-oauth/bot-tool-owned-sign-in'
import {
  cancelBotToolSignInAttempt,
  finishBotToolSignInAttempt,
  isBotToolSignInOpen,
  startBotToolSignInAttempt,
  waitBotToolSignInAttempt
} from '../../../../../bots/tool-oauth/bot-tool-sign-in-attempts'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../../../core'
import { rpcCallerOperationKey } from '../../../callers/rpc-caller-identity'
import { targetBot } from './tools-target'
import { endSignInWithAccess } from '../../../../../bots/team-share/bot-share-chats'

/** The device asking, by the identity its connection proved; the bot's own chat and runs are refused. */
function signInOwner(callerSessionId: string | undefined, context: RpcContext): string {
  context.runtime.parts.bots.records.assertEnabled()
  if (botOfCaller(context.runtime, callerSessionId, context.pairedDeviceId)) {
    throw new InvalidArgumentError('A bot can’t sign itself in to apps. Sign in from Orca.')
  }
  if (!context.caller) {
    throw new Error('This client can’t sign in to apps on this computer.')
  }
  return rpcCallerOperationKey(context.caller)
}

/** Fixed copy for a sign-in failure; never provider text. */
export async function inHostWords<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    throw error instanceof BotToolSignInError ? new Error(botToolSignInMessage(error)) : error
  }
}

export const BOT_TOOLS_OWNED_SIGN_IN_METHODS = [
  defineMethod({
    name: 'bots.tools.signIn.start',
    permission: 'workspace',
    share: SHARE_BY_BOT,
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: BotToolSignInStart,
    handler: async (params, context): Promise<BotToolSignInAttemptView> => {
      const owner = signInOwner(params.callerSessionId, context)
      const folder = botHomeFolder(targetBot(params, context))
      return inHostWords(async () => {
        const key = await ownedSignInKey(folder, params.name, { signal: context.signal })
        if (!key) {
          throw new InvalidArgumentError('Orca doesn’t sign in to this tool.')
        }
        const attempt = await startBotToolSignInAttempt(
          owner,
          key,
          params.mode,
          params.callerLoopbackPort !== undefined
            ? { callerLoopbackPort: params.callerLoopbackPort }
            : undefined
        )
        endSignInWithAccess(context, {
          isOpen: () => isBotToolSignInOpen(attempt.flowId),
          end: () => cancelBotToolSignInAttempt(owner, attempt.flowId, { evenExchanging: true })
        })
        return attempt
      })
    }
  }),
  defineMethod({
    name: 'bots.tools.signIn.wait',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: BotToolSignInWait,
    handler: (params, context) =>
      waitBotToolSignInAttempt(
        signInOwner(params.callerSessionId, context),
        params.flowId,
        params.afterRevision,
        context.signal
      )
  }),
  defineMethod({
    name: 'bots.tools.signIn.finish',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: BotToolSignInFinish,
    handler: (params, context) => {
      const owner = signInOwner(params.callerSessionId, context)
      return inHostWords(() => finishBotToolSignInAttempt(owner, params.flowId, params.query))
    }
  }),
  defineMethod({
    name: 'bots.tools.signIn.cancel',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: BotToolSignInFlow,
    handler: (params, context) =>
      cancelBotToolSignInAttempt(signInOwner(params.callerSessionId, context), params.flowId)
  })
]
