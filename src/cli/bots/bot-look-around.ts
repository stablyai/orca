import type { CommandHandler } from '../dispatch/dispatch'
import { LOOK_AROUND_EVERY_LABELS, type BotLookAround } from '../../shared/bots/bot-look-around'
import {
  getOptionalStringFlag,
  getPresentStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { callerChat } from '../automations/automation-caller-chat'
import { callBots, findBot } from './bot-client'

/** `--on` / `--off` style pairs; both at once is a mistake, not a choice. */
function choice(
  flags: Map<string, string | boolean>,
  yes: string,
  no: string
): boolean | undefined {
  const on = flags.get(yes) === true
  const off = flags.get(no) === true
  if (on && off) {
    throw new RuntimeClientError('invalid_argument', `Use --${yes} or --${no}, not both`)
  }
  return on ? true : off ? false : undefined
}

export const BOT_LOOK_AROUND_HANDLERS: Record<string, CommandHandler> = {
  'bot suggest': async ({ flags, client, json }) => {
    const link = getOptionalStringFlag(flags, 'link')
    const result = await callBots<'bots.suggest', Record<string, unknown>>(client, 'bots.suggest', {
      ...callerChat(),
      title: getRequiredStringFlag(flags, 'title'),
      why: getRequiredStringFlag(flags, 'why'),
      ask: getRequiredStringFlag(flags, 'ask'),
      ...(link ? { link } : {})
    })
    printResult(result, json, (value) => `Suggested: ${value.suggestion.title}`)
  },
  'bot look-around show': async ({ flags, client, json }) => {
    const selector = getPresentStringFlag(flags, 'bot')
    const botId = selector ? (await findBot(client, selector)).id : undefined
    const result = await callBots<{ botId: string; lookAround: Omit<BotLookAround, 'since'> }>(
      client,
      'bots.lookAround.show',
      { ...callerChat(), ...(botId ? { botId } : {}) }
    )
    printResult(result, json, ({ lookAround: { on, every, weekdaysOnly, focus } }) =>
      [
        `Look around: ${on ? 'on' : 'off'}`,
        `Schedule: ${LOOK_AROUND_EVERY_LABELS[every]} (${weekdaysOnly ? 'weekdays' : 'every day'})`,
        `Focus: ${focus || 'Anything waiting on the owner'}`
      ].join('\n')
    )
  },
  'bot look-around set': async ({ flags, client, json }) => {
    const selector = getPresentStringFlag(flags, 'bot')
    const botId = selector ? (await findBot(client, selector)).id : undefined
    const every = getOptionalStringFlag(flags, 'every')
    const focus = flags.get('focus')
    const on = choice(flags, 'on', 'off')
    const weekdaysOnly = choice(flags, 'weekdays-only', 'every-day')
    const result = await callBots<'bots.lookAround.set', Record<string, unknown>>(
      client,
      'bots.lookAround.set',
      {
        ...callerChat(),
        ...(botId ? { botId } : {}),
        ...(on !== undefined ? { on } : {}),
        ...(every ? { every } : {}),
        ...(weekdaysOnly !== undefined ? { weekdaysOnly } : {}),
        // An empty --focus clears it.
        ...(typeof focus === 'string' ? { focus } : focus === true ? { focus: '' } : {})
      }
    )
    printResult(result, json, (value) => value.change)
  }
}
