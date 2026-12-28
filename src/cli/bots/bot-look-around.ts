import type { CommandHandler } from '../dispatch/dispatch'
import {
  getOptionalStringFlag,
  getPresentStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { callerChat } from '../automations/automation-caller-chat'
import { z } from 'zod'
import { BOTS_LOOK_AROUND_CUSTOM_RUNTIME_CAPABILITY } from '#shared/bot-runtime-capabilities'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { callBots, findBot } from './bot'
import { getLookAroundCustomFlags, getLookAroundTimeZoneFlag } from './bot-look-around-flags'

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

const HostCapabilities = z.object({ capabilities: z.array(z.string()).optional() })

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
  'bot look-around set': async ({ flags, client, json }) => {
    const selector = getPresentStringFlag(flags, 'bot')
    const botId = selector ? (await findBot(client, selector)).id : undefined
    const every = getOptionalStringFlag(flags, 'every')
    const focus = flags.get('focus')
    const on = choice(flags, 'on', 'off')
    const custom = getLookAroundCustomFlags(flags)
    const timeZone = getLookAroundTimeZoneFlag(flags)
    const weekdaysOnly = choice(flags, 'weekdays-only', 'every-day')
    const params = {
      ...callerChat(),
      ...(botId ? { botId } : {}),
      ...(on !== undefined ? { on } : {}),
      ...(every ? { every } : {}),
      ...(weekdaysOnly !== undefined ? { weekdaysOnly } : {}),
      ...custom,
      ...timeZone,
      // An empty --focus clears it.
      ...(typeof focus === 'string' ? { focus } : focus === true ? { focus: '' } : {})
    }
    // An older host drops custom hours and the zone, and would answer "unchanged".
    const needsCustom =
      every === 'custom' || custom.custom !== undefined || timeZone.timeZone !== undefined
    const result = await client.call<RpcResultByMethod['bots.lookAround.set']>(
      'bots.lookAround.set',
      params,
      needsCustom
        ? {
            requestSelection: {
              paramsForStatus: (raw) => {
                const status = HostCapabilities.safeParse(raw)
                if (!status.success) {
                  throw new RuntimeClientError(
                    'invalid_runtime_response',
                    'The Orca host returned an invalid status response.'
                  )
                }
                if (
                  !status.data.capabilities?.includes(BOTS_LOOK_AROUND_CUSTOM_RUNTIME_CAPABILITY)
                ) {
                  throw new RuntimeClientError(
                    'incompatible_runtime',
                    'This bot’s Orca host can’t keep custom Look around hours or a time zone yet. Update Orca on that host, or use one of the presets with --every.'
                  )
                }
                return params
              }
            }
          }
        : undefined
    )
    printResult(result, json, (value) => value.change)
  }
}
