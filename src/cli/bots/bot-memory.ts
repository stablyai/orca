// `orca bot memory status` and `orca bot memory budget`: inspect MEMORY.md size/lines/budget
// and configure the optional per-bot UTF-8 byte budget.
import {
  BOT_MEMORY_BUDGET_MAX_BYTES,
  BOT_MEMORY_BUDGET_MIN_BYTES,
  parseBotMemoryBudgetBytes,
  type BotMemoryStatus
} from '#shared/bots/soul-memory/bot-memory-budget'
import type { CommandHandler } from '../dispatch/dispatch'
import { getPresentStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { callerChat } from '../automations/automation-caller-chat'
import { callBots, findBot } from './bot'

export type BotMemoryBudgetResult = BotMemoryStatus & { changed: boolean }

async function callBotMemoryMethod<TResult>(
  client: Parameters<CommandHandler>[0]['client'],
  method: string,
  params: Record<string, unknown>,
  incompatibleMessage: string
) {
  return callBots<TResult>(client, method, params).catch((error: unknown) => {
    if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
      throw new RuntimeClientError('incompatible_runtime', incompatibleMessage)
    }
    throw error
  })
}

export function parseBotMemoryBudgetFlags(flags: Map<string, string | boolean>): {
  bytes: number | null | undefined
} {
  const off = flags.get('off') === true
  const hasBytes = flags.has('bytes')
  if (off && hasBytes) {
    throw new RuntimeClientError('invalid_argument', 'Use --bytes or --off, not both.')
  }
  if (off) {
    return { bytes: null }
  }
  if (!hasBytes) {
    return { bytes: undefined }
  }
  const raw = flags.get('bytes')
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw new RuntimeClientError('invalid_argument', 'Missing value for --bytes')
  }
  const parsed = parseBotMemoryBudgetBytes(raw)
  if (parsed === null) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Invalid value for --bytes: pass a whole number between ${BOT_MEMORY_BUDGET_MIN_BYTES} and ${BOT_MEMORY_BUDGET_MAX_BYTES}, or --off.`
    )
  }
  return { bytes: parsed }
}

function byteCount(bytes: number): string {
  return `${bytes} ${bytes === 1 ? 'byte' : 'bytes'}`
}

export function formatBotMemoryStatus(status: BotMemoryStatus): string {
  const counts =
    status.budgetBytes === null
      ? `${byteCount(status.bytes)}`
      : `${status.bytes} / ${byteCount(status.budgetBytes)}`
  const budgetLine =
    status.budgetBytes === null
      ? 'Budget: off'
      : status.overBudget
        ? `Budget: over by ${byteCount(status.overBudgetBytes)}`
        : `Budget: ok (${byteCount(status.remainingBudgetBytes ?? 0)} remaining)`
  return [
    `MEMORY.md: ${counts}, ${status.lines} / ${status.lineCap} lines (${status.facts} facts)`,
    budgetLine
  ].join('\n')
}

export function formatBotMemoryBudget(result: BotMemoryBudgetResult): string {
  const budget =
    result.budgetBytes === null
      ? 'memory byte budget off'
      : `memory byte budget set to ${byteCount(result.budgetBytes)}`
  const over = result.overBudget ? `, over by ${byteCount(result.overBudgetBytes)}` : ''
  return `${result.name}: ${budget} (${byteCount(result.bytes)}, ${result.lines} / ${result.lineCap} lines${over})`
}

export const BOT_MEMORY_HANDLERS: Record<string, CommandHandler> = {
  'bot memory status': async ({ flags, client, json }) => {
    const selector = getPresentStringFlag(flags, 'bot')
    const botId = selector ? (await findBot(client, selector)).id : undefined
    const result = await callBotMemoryMethod<BotMemoryStatus>(
      client,
      'bots.memory.status',
      {
        ...callerChat(),
        ...(botId ? { botId } : {})
      },
      'This Orca cannot report bot memory status yet. Update Orca and try again.'
    )
    printResult(result, json, formatBotMemoryStatus)
  },
  'bot memory budget': async ({ flags, client, json }) => {
    const { bytes } = parseBotMemoryBudgetFlags(flags)
    const selector = getPresentStringFlag(flags, 'bot')
    const botId = selector ? (await findBot(client, selector)).id : undefined
    const result = await callBotMemoryMethod<BotMemoryBudgetResult>(
      client,
      'bots.memory.budget',
      {
        ...callerChat(),
        ...(botId ? { botId } : {}),
        ...(bytes !== undefined ? { bytes } : {})
      },
      'This Orca cannot configure bot memory budgets yet. Update Orca and try again.'
    )
    printResult(result, json, formatBotMemoryBudget)
  }
}
