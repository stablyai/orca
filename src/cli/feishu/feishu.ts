// `orca feishu post @owner`: the bot's own message to its paired owner's DM, proven on the host.
import {
  larkOwnerDmRefusalLine,
  type LarkOwnerDmPostResult
} from '../../shared/connector-bot-lark-contract'
import { readInjectedAgentSessionId } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { getOptionalStringFlag, getRequiredStringFlag } from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { notABotSessionLine } from '../slack/slack'
import { readMessageText } from '../slack/slack-action-args'
import { callBots } from '../bots/bot'

export const FEISHU_HANDLERS: Record<string, CommandHandler> = {
  'feishu post': async ({ flags, client, cwd, json }) => {
    const callerSessionId = readInjectedAgentSessionId()
    if (!callerSessionId) {
      throw new RuntimeClientError('not_a_bot_session', notABotSessionLine('feishu'))
    }
    const to = getRequiredStringFlag(flags, 'ref').trim()
    // A blank recipient names nobody; it must not quietly become the owner's DM.
    if (!to) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Name the owner to send to, for example @owner.'
      )
    }
    const text = await readMessageText(flags, cwd, true)
    const appId = getOptionalStringFlag(flags, 'app')?.trim()
    const answer = await callBots<LarkOwnerDmPostResult>(client, 'bots.lark.postOwner', {
      callerSessionId,
      text,
      to,
      ...(appId ? { appId } : {})
    })
    const result = answer.result
    if (!result.ok) {
      throw new RuntimeClientError(result.refusal, larkOwnerDmRefusalLine(result, to))
    }
    printResult(
      { ...answer, result: { posted: true, appId: result.appId } },
      json,
      () => "Posted to your owner's Feishu DM as this bot."
    )
  }
}
