import { z } from 'zod'
import { normalizeTelegramUsername } from '#shared/connector-bot-telegram-contract'
import { parseJsonOrNull } from '#shared/json/parse-json-or-null'
import { getPresentNonBlankStringFlag } from '../arguments/flags'
import { callBots } from '../bots/bot-client'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'

// Pick only structured fields from the connector's diagnostics export. Never print free-form errors.
const pollStatus = z.object({
  maskedBotId: z.string().regex(/^\*{3}\d{0,3}$/),
  pollState: z.string(),
  recentTransitions: z.array(z.object({ at: z.iso.datetime(), from: z.string(), to: z.string() })),
  recentApiErrors: z.array(
    z.object({
      at: z.iso.datetime(),
      method: z.string(),
      httpStatus: z.number(),
      errorCode: z.number().optional(),
      kind: z.string()
    })
  )
})

export const telegramStatus: CommandHandler = async ({ flags, client, json }) => {
  const workspace = getPresentNonBlankStringFlag(flags, 'workspace')
  const { result } = await callBots(client, 'bots.telegram.state')
  if (!result.ok) {
    throw new RuntimeClientError(result.error, 'Could not read Telegram connections on this host.')
  }
  const username = workspace?.startsWith('@')
    ? normalizeTelegramUsername(workspace).toLowerCase()
    : undefined
  const bots = result.value.bots.filter(
    (bot) =>
      !workspace ||
      workspace === `telegram:${bot.telegramBotId}:workspace` ||
      (username && normalizeTelegramUsername(bot.botUsername).toLowerCase() === username)
  )
  if (bots.length > 1) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Choose one Telegram bot with --workspace @your_bot or its Telegram workspace ref.'
    )
  }
  const [bot] = bots
  if (!bot) {
    throw new RuntimeClientError(
      'not_found',
      workspace
        ? 'No matching Telegram workspace on this host.'
        : 'No Telegram bots configured on this host.'
    )
  }

  const response = await callBots(client, 'bots.telegram.exportDiagnostics', {
    telegramBotId: bot.telegramBotId
  })
  if (!response.result.ok) {
    throw new RuntimeClientError(response.result.error, 'Could not read Telegram diagnostics.')
  }
  const status = pollStatus.safeParse(parseJsonOrNull(response.result.value.json))
  if (!status.success) {
    throw new RuntimeClientError(
      'invalid_response',
      'The host returned unreadable Telegram diagnostics.'
    )
  }
  printResult({ ...response, result: status.data }, json, (data) => {
    // Keep the poller's order within each list when several entries share a millisecond.
    const history = [...data.recentTransitions, ...data.recentApiErrors]
      .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
      .map((entry) =>
        'from' in entry
          ? `${entry.at}  ${entry.from} -> ${entry.to}`
          : `${entry.at}  ${entry.method}  ${entry.kind}${entry.httpStatus ? ` (HTTP ${entry.httpStatus})` : ''}`
      )
    return [`Telegram ${data.maskedBotId}: ${data.pollState}`, ...history].join('\n')
  })
}
