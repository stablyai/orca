// `orca bot group create --offer`: shows the owner a card proposing a group chat, which creates
// nothing until they press Create group. Groups are run by their owner, in Orca.
import { readInjectedAgentSessionId } from '#shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { BOT_GROUP_OFFER_MAX_MEMBERS } from '#shared/bots/groups/bot-group-offer'
import type { CommandHandler } from '../dispatch/dispatch'
import {
  getOptionalStringFlag,
  getRepeatedStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { callBots } from './bot-client'

export const BOT_GROUP_CREATE_HANDLERS: Record<string, CommandHandler> = {
  'bot group create': async ({ flags, client, json }) => {
    // Only the owner creates a group, in Orca; from the CLI a bot can only propose one.
    if (!flags.has('offer')) {
      throw new RuntimeClientError(
        'invalid_argument',
        'A bot can’t create a group. Propose one with --offer; your owner creates it from the card.'
      )
    }
    const callerSessionId = readInjectedAgentSessionId()
    if (!callerSessionId) {
      throw new RuntimeClientError('invalid_argument', "Run this from a bot's chat.")
    }
    const name = getRequiredStringFlag(flags, 'name')
    const selectors = getRepeatedStringFlag(flags, 'bot')
    if (selectors.length === 0) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Missing required --bot. Name at least one bot with --bot <name>, as `orca bot list` shows them.'
      )
    }
    const botIds: string[] = []
    const { result: listResult } = await callBots(client, 'bots.list')
    for (const selector of selectors) {
      const key = selector.toLowerCase()
      const bot =
        listResult.bots.find((entry) => entry.id === selector) ??
        listResult.bots.find((entry) => entry.name.toLowerCase() === key)
      if (!bot) {
        throw new RuntimeClientError(
          'invalid_argument',
          `No bot named ${selector}. Check \`orca bot list\` for bots on this computer.`
        )
      }
      botIds.push(bot.id)
    }
    if (botIds.length > BOT_GROUP_OFFER_MAX_MEMBERS) {
      throw new RuntimeClientError(
        'invalid_argument',
        `A group offer can have at most ${BOT_GROUP_OFFER_MAX_MEMBERS} bots.`
      )
    }
    const purpose = getOptionalStringFlag(flags, 'purpose')
    const result = await callBots(client, 'bots.groups.createOffer', {
      callerSessionId,
      name,
      botIds,
      ...(purpose ? { purpose } : {}),
      ...(flags.has('without-me') ? { withoutCaller: true as const } : {})
    })
    printResult(result, json, (value) => value.message)
  }
}
