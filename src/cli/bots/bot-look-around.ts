import type { CommandHandler } from '../dispatch/dispatch'
import {
  getOptionalStringFlag,
  getPresentNonBlankStringFlag,
  getPresentStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { assertHostCapability } from '../accounts/host-sign-in-driver'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { callerChat } from '../automations/automation-caller-chat'
import { getTimezoneFlags } from '../automations/automation-timezone-flag'
import { BOTS_TIMEZONE_RUNTIME_CAPABILITY } from '../../shared/bot-runtime-capabilities'
import { callBots, findBot } from './bot'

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

/** `none` takes the saved zone off, as `--trigger none` takes off an automation's schedule. */
function timezoneFlag(flags: Map<string, string | boolean>): string | null | undefined {
  return getPresentNonBlankStringFlag(flags, 'timezone') === 'none'
    ? null
    : getTimezoneFlags(flags).timezone
}

export const BOT_LOOK_AROUND_HANDLERS: Record<string, CommandHandler> = {
  'bot suggest': async ({ flags, client, json }) => {
    const link = getOptionalStringFlag(flags, 'link')
    const result = await callBots<{ suggestion: { id: string; title: string } }>(
      client,
      'bots.suggest',
      {
        ...callerChat(),
        title: getRequiredStringFlag(flags, 'title'),
        why: getRequiredStringFlag(flags, 'why'),
        ask: getRequiredStringFlag(flags, 'ask'),
        ...(link ? { link } : {})
      }
    )
    printResult(result, json, (value) => `Suggested: ${value.suggestion.title}`)
  },
  'bot look-around set': async (ctx) => {
    const { flags, client, json } = ctx
    const timezone = timezoneFlag(flags)
    const selector = getPresentStringFlag(flags, 'bot')
    const botId = selector ? (await findBot(client, selector)).id : undefined
    const every = getOptionalStringFlag(flags, 'every')
    const focus = flags.get('focus')
    const on = choice(flags, 'on', 'off')
    const weekdaysOnly = choice(flags, 'weekdays-only', 'every-day')
    if (timezone !== undefined) {
      // An older host drops the field and still answers as if it had saved it.
      await assertHostCapability(
        ctx,
        BOTS_TIMEZONE_RUNTIME_CAPABILITY,
        "This host's Orca is too old for --timezone on Look around. Update Orca on that host, or run the command without --timezone."
      )
    }
    const result = await callBots<{ change: string }>(client, 'bots.lookAround.set', {
      ...callerChat(),
      ...(botId ? { botId } : {}),
      ...(on !== undefined ? { on } : {}),
      ...(every ? { every } : {}),
      ...(weekdaysOnly !== undefined ? { weekdaysOnly } : {}),
      ...(timezone !== undefined ? { timezone } : {}),
      // An empty --focus clears it.
      ...(typeof focus === 'string' ? { focus } : focus === true ? { focus: '' } : {})
    })
    printResult(result, json, (value) => value.change)
  }
}
