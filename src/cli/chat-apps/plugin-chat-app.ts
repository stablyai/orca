// `orca chat-app`: chat apps that a plugin connects.
import type { ConnectorActionVerb } from '#shared/connector-action-contract'
import { getPresentStringFlag, getRequiredStringFlag } from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { coreChatActionArgs } from './chat-app-args'
import { botSessionIdFor, callChatAct } from './chat-app-cli'
import { formatCoreActionResult } from './chat-app-format'

const COMMAND = 'chat-app'

const act =
  (verb: Extract<ConnectorActionVerb, 'find' | 'post'>): CommandHandler =>
  async ({ flags, client, json, cwd }) => {
    const sessionId = botSessionIdFor(COMMAND)
    const ref =
      verb === 'find' ? getPresentStringFlag(flags, 'query') : getRequiredStringFlag(flags, 'ref')
    const args = await coreChatActionArgs(verb, flags, cwd)
    const answer = await callChatAct(
      client,
      { sessionId, source: 'plugin', verb, ...(ref ? { ref } : {}), args },
      { command: COMMAND }
    )
    printResult(answer, json, (result) => formatCoreActionResult(verb, result))
  }

export const PLUGIN_CHAT_APP_HANDLERS: Record<string, CommandHandler> = {
  [`${COMMAND} find`]: act('find'),
  [`${COMMAND} post`]: act('post')
}
