import {
  BotUsageParams,
  type BotUsageCounts,
  type BotUsageReport
} from '../../shared/agent-usage/analytics/bot-usage'
import type { CommandHandler } from '../dispatch/dispatch'
import { getOptionalStringFlag, getPresentStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { callerChat } from '../automations/automation-caller-chat'
import { callBots, findBot } from './bot'

function formatCounts(usage: BotUsageCounts | null): string {
  if (!usage) {
    return 'unavailable (no attributed measurements in this range)'
  }
  const cost =
    usage.estimatedCostUsd === null
      ? `unknown; priced subtotal ${usage.pricedSubtotalUsd === null ? 'unknown' : `$${usage.pricedSubtotalUsd.toFixed(6)}`}`
      : `$${usage.estimatedCostUsd.toFixed(6)}`
  return `input ${usage.inputTokens}, cache read ${usage.cacheReadTokens}, cache write ${usage.cacheWriteTokens}, output ${usage.outputTokens}, reasoning ${usage.reasoningOutputTokens ?? 'unreported'} (included in output), total ${usage.totalTokens}; API estimate ${cost}${usage.inferredPricing ? ' (inferred pricing)' : ''}; unpriced rows ${usage.unpricedRows}`
}

export function formatBotUsage(report: BotUsageReport): string {
  const lines = [
    `${report.bot} (${report.botId}) — ${report.from} through ${report.to}; host timezone ${report.timezone}`,
    'Dates select persisted calendar-day buckets; their historical timezone is unverified.',
    'Scope: selected host, native sessions only. Coverage: incomplete.',
    'API-equivalent estimates; actual billing and subscription quota unavailable.',
    `Measured bot total (partial): ${formatCounts(report.measuredTotal)}`,
    `Remote dispatches excluded: ${report.coverage.remoteDispatches}; workers without a session: ${report.coverage.workersWithoutSession}; records unavailable: ${report.coverage.recordsUnavailable}; worker depth limit: ${report.coverage.workerDepthLimit}.`,
    `Unsupported providers: ${report.coverage.unsupportedProviders.join(', ') || 'none observed'}.`,
    `Unproven session origins excluded: ${report.coverage.unprovenSessionOrigins}; nonexclusive session roots excluded: ${report.coverage.nonexclusiveSessionRoots}.`
  ]
  for (const provider of report.providers) {
    lines.push(
      `${provider.provider}: tracking ${provider.scanState.enabled ? 'on' : 'off'}; last scan ${provider.scanState.lastScanCompletedAt === null ? 'never' : new Date(provider.scanState.lastScanCompletedAt).toISOString()}${provider.scanState.isScanning ? '; scan in progress' : ''}${provider.scanState.lastScanError ? '; last scan failed' : ''}`
    )
    lines.push(`  Bot total: ${formatCounts(provider.total)}`)
    for (const entity of provider.entities) {
      lines.push(
        `  ${entity.kind} ${entity.entityId}${entity.kind === 'worker' ? ` (chat ${entity.chatId ?? 'unassigned'})` : ''}: ${formatCounts(entity.usage)}`
      )
    }
    lines.push(
      `  Unmatched host usage (includes other bots; excluded): ${formatCounts(provider.unmatchedHostUsage)}`
    )
    lines.push(
      `  Legacy rows without session identity: ${provider.legacyRows}; ambiguous or unproven sessions excluded: ${provider.excludedSessions}.`
    )
    if (provider.outsideRangeEntities > 0) {
      lines.push(
        `  Entities with measurements only outside this range: ${provider.outsideRangeEntities} (details omitted).`
      )
    }
  }
  return lines.join('\n')
}

export const BOT_USAGE_HANDLERS: Record<string, CommandHandler> = {
  'bot usage': async ({ flags, client, json }) => {
    const selector = getPresentStringFlag(flags, 'bot')
    const validated = BotUsageParams.safeParse({
      ...callerChat(),
      from: getOptionalStringFlag(flags, 'from'),
      to: getOptionalStringFlag(flags, 'to')
    })
    if (!validated.success) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Pass --from and --to as valid inclusive dates (YYYY-MM-DD), with --from on or before --to.'
      )
    }
    const botId = selector ? (await findBot(client, selector)).id : undefined
    const response = await callBots(client, 'bots.usage', {
      ...validated.data,
      ...(botId ? { botId } : {})
    })
    printResult(response, json, formatBotUsage)
  }
}
