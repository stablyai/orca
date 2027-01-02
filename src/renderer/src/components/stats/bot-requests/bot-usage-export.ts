import type { BotRequestUsage } from '#shared/agent-usage/analytics/bot-request-usage'
import { saveNativeChatAttachment } from '@/components/native-chat/media/files/native-chat-attachment-save'

function csvCell(value: unknown) {
  const field = String(value ?? '')
  const safe = /^[\s\p{Cc}]*[=+@-]/u.test(field) ? `'${field}` : field
  return `"${safe.replaceAll('"', '""')}"`
}

function attribution(turn: BotRequestUsage['turns'][number]) {
  if (!turn.usage.length) {
    return 'unmeasured'
  }
  return turn.requestId ? 'linked_request' : turn.botId ? 'executor_only' : 'unassigned'
}

function usageExport(report: BotRequestUsage, format: 'csv' | 'json') {
  const { from, through, truncated, providers, turns } = report
  if (format === 'json') {
    return JSON.stringify(
      {
        from,
        through,
        truncated,
        providers,
        turns: turns.map((turn) => ({ ...turn, attribution: attribution(turn) }))
      },
      null,
      2
    )
  }
  const lines = [
    'bot,chat,turn,request,item,automation,attempt,retry,origin,outcome,started_ms,ended_ms,turn_duration_ms,queue_ms,provider,gap,day,model,input,cache_read,cache_write,output,reasoning_subset,total,estimated_usd,truncated,trigger,approval_open_ms,retry_gap_ms,attribution'
  ]
  for (const t of turns) {
    const row = [
      t.botId,
      t.chatId,
      t.turnId,
      t.requestId,
      t.itemId,
      t.automationId,
      t.attemptId,
      t.retry,
      t.origin,
      t.outcome,
      t.startedAt,
      t.endedAt,
      t.durationMs,
      t.queueMs,
      t.provider,
      t.gap
    ]
    for (const u of t.usage.length ? t.usage : [null]) {
      lines.push(
        [
          ...row,
          u?.day,
          u?.model,
          u?.input,
          u?.cacheRead,
          u?.cacheWrite,
          u?.output,
          u?.reasoning,
          u?.total,
          u?.estimatedUsd,
          truncated,
          t.trigger,
          t.approvalMs,
          t.retryGapMs,
          attribution(t)
        ]
          .map(csvCell)
          .join(',')
      )
    }
  }
  return lines.join('\r\n')
}

export async function saveUsageReport(report: BotRequestUsage, format: 'csv' | 'json') {
  const text = new TextEncoder().encode(usageExport(report, format))
  function* chunks() {
    const size = 64 * 1024
    for (let start = 0; start < text.length; start += size) {
      yield text.subarray(start, start + size)
    }
  }
  return saveNativeChatAttachment(`bot-usage-${report.from}-${report.through}.${format}`, chunks())
}
