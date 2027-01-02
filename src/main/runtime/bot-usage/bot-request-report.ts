import { createHash } from 'node:crypto'
import type {
  BotRequestUsage,
  BotUsageGap,
  BotUsageTurn
} from '#shared/agent-usage/analytics/bot-request-usage'
import type { ReadonlyAutomationRun } from '#shared/automations/history/automation-run'
import { formatLocalDay } from '../../usage/reporting/range-query/usage-calendar-range'
import {
  dispatchKey,
  requestLineage,
  runKey,
  turnKey,
  usageRunStart,
  type UsageHistory
} from './request-lineage'
import type {
  ProviderMeasurements,
  TurnMeasurement,
  UsageProvider
} from '../../usage/bot-requests/turn-measurements'

export type UsageReportInput = UsageHistory & {
  bots: { id: string; name: string }[]
  owners: ReadonlyMap<string, string>
  from: string
  through: string
  truncated: boolean
  measurements: Record<UsageProvider, ProviderMeasurements>
}

function opaque(kind: string, id: string) {
  return createHash('sha256').update(kind).update('\0').update(id).digest('hex').slice(0, 16)
}

const providerKey = (provider: string, session: string, key: string) =>
  JSON.stringify([provider, session, key])

/** One provider receipt can have only one journal owner, even across forks and provider changes. */
function matchMeasurements({ chats, measurements }: UsageReportInput) {
  const owners = new Map<string, BotUsageTurn['turnId'] | null>()
  for (const chat of chats) {
    const threads = new Set(
      chat.handles.filter((h) => h.provider === 'codex').map((h) => h.nativeId)
    )
    for (const turn of chat.turns) {
      const id = turnKey(chat.sessionId, turn.id)
      const claim = (key: string) => {
        if (owners.has(key) && owners.get(key) !== id) {
          owners.set(key, null)
        } else {
          owners.set(key, id)
        }
      }
      // Forks retain turn ids. A missing provider opener is safe only in a single thread.
      const thread = turn.threadId ?? (threads.size === 1 ? threads.values().next().value : null)
      if (thread && threads.has(thread)) {
        claim(providerKey('codex', thread, turn.providerTurnId))
      }
      for (const key of turn.claudeKeys) {
        claim(key)
      }
    }
  }
  const incomplete = {
    claude: new Set(measurements.claude.incompleteSessions),
    codex: new Set(measurements.codex.incompleteSessions)
  }
  const byTurn = new Map<string, { provider: UsageProvider; rows: TurnMeasurement[] } | null>()
  for (const provider of ['claude', 'codex'] as const) {
    for (const row of measurements[provider].rows) {
      const id = owners.get(
        provider === 'codex' ? providerKey(provider, row.sessionId, row.key) : row.key
      )
      if (!id) {
        if (provider === 'claude') {
          incomplete.claude.add(row.sessionId)
        }
        continue
      }
      const entry = byTurn.get(id)
      if (entry === null || (entry && entry.provider !== provider)) {
        byTurn.set(id, null)
      } else if (entry) {
        entry.rows.push(row)
      } else {
        byTurn.set(id, { provider, rows: [row] })
      }
    }
  }
  return { byTurn, incomplete }
}

function modelLabel(model: string | null | undefined): string | null {
  // A custom endpoint can put an arbitrary string, even a path, in the model field.
  return model && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}(?: \(fast\))?$/.test(model) ? model : null
}

function usageRow(row: TurnMeasurement): BotUsageTurn['usage'][number] {
  const { day, model, input, cacheRead, cacheWrite, output, reasoning, total, estimatedUsd } = row
  return {
    day,
    model: modelLabel(model),
    input,
    cacheRead,
    cacheWrite,
    output,
    reasoning,
    total,
    estimatedUsd
  }
}

function runGap(
  run: ReadonlyAutomationRun,
  measurements: UsageReportInput['measurements']
): BotUsageGap {
  switch (run.usage?.unavailableReason) {
    case 'ambiguous_session':
      return 'ambiguous'
    case 'provider_unsupported':
      return 'unsupported'
    case 'usage_not_enabled':
      return 'disabled'
    case 'scan_failed':
    case 'remote_usage_unavailable':
      return 'unavailable'
    case 'no_matching_session':
    case 'run_not_finished':
    case undefined:
    case null:
      return run.usage?.provider ? missing(run.usage.provider, measurements) : 'unmatched'
  }
}

function missing(provider: string, measurements: UsageReportInput['measurements']): BotUsageGap {
  if (provider !== 'claude' && provider !== 'codex') {
    return 'unsupported'
  }
  const data = measurements[provider]
  return !data.enabled
    ? 'disabled'
    : !data.scannedAt || data.truncated
      ? 'unavailable'
      : 'unmatched'
}

function reportLinks(input: UsageReportInput) {
  const { from, through } = input
  const lineage = requestLineage(input)
  const inRange = (time: number) => {
    const day = formatLocalDay(new Date(time))
    return day >= from && day <= through
  }
  const identity = (id: string, bot: string | null, chat: string | null) => {
    const { origin, request, item, automation, attempt, retry } = lineage(id)
    return {
      origin,
      turnId: opaque('turn', id),
      botId: bot && opaque('bot', bot),
      chatId: chat && opaque('chat', chat),
      requestId: request && opaque('request', request),
      itemId: item && opaque('item', item),
      automationId: automation && opaque('automation', automation),
      retryGapMs: null,
      attemptId: attempt && opaque('attempt', attempt),
      retry
    }
  }
  return { identity, inRange }
}

type ReportLinks = ReturnType<typeof reportLinks>

function measuredTurns(input: UsageReportInput, { identity, inRange }: ReportLinks) {
  const { owners, chats, measurements } = input
  const { byTurn, incomplete } = matchMeasurements(input)
  const turns: BotUsageTurn[] = []
  const seen = new Set<string>()
  const linked = { codex: 0, claude: 0 }
  for (const chat of chats) {
    for (const turn of chat.turns) {
      // A person can reuse a worker chat. Only its linked dispatches belong in bot totals.
      const botId = turn.dispatchId ? owners.get(dispatchKey(turn.dispatchId)) : chat.botId
      if (!botId) {
        continue
      }
      const id = turnKey(chat.sessionId, turn.id)
      const measured = byTurn.get(id)
      if (
        !measured &&
        turn.outcome !== 'running' &&
        !inRange(turn.startedAt) &&
        !(turn.endedAt && inRange(turn.endedAt))
      ) {
        continue
      }
      const provider =
        measured?.provider ??
        (turn.threadId ? 'codex' : turn.claudeKeys.length ? 'claude' : chat.provider)
      for (const runId of turn.answeredRuns) {
        seen.add(runKey(runId))
      }
      if (turn.dispatchId) {
        seen.add(dispatchKey(turn.dispatchId))
      }
      if (measured) {
        linked[measured.provider] += measured.rows.reduce((sum, row) => sum + row.total, 0)
      }
      const partial =
        measured &&
        (measurements[measured.provider].truncated ||
          !inRange(turn.startedAt) ||
          !turn.endedAt ||
          measured.rows.some((row) => incomplete[measured.provider].has(row.sessionId)) ||
          turn.outcome === 'running' ||
          (turn.endedAt ?? 0) > (measurements[measured.provider].scannedAt ?? 0))
      turns.push({
        ...identity(id, botId, chat.chatId),
        provider,
        outcome: turn.outcome,
        startedAt: turn.startedAt,
        endedAt: turn.endedAt,
        durationMs: turn.durationMs,
        approvalMs: turn.approvalMs,
        trigger: turn.trigger,
        queueMs: turn.queueMs,
        gap: measured
          ? partial
            ? 'partial'
            : null
          : measured === null
            ? 'ambiguous'
            : missing(provider, measurements),
        usage: measured?.rows.map(usageRow) ?? []
      })
    }
  }

  return { turns, seen, linked }
}

function retainedOutcome(run: ReadonlyAutomationRun): BotUsageTurn['outcome'] {
  if (run.status.startsWith('skipped_')) {
    return run.status === 'skipped_precheck' ? 'precheck' : 'skipped'
  }
  if (run.notStarted) {
    return 'notStarted'
  }
  if (run.status === 'dispatch_failed') {
    return run.errorCode === 'runCancelled' ? 'cancelled' : 'failed'
  }
  return run.status === 'completed' ? 'success' : 'unknown'
}

function retainedAttempts(
  input: UsageReportInput,
  { identity, inRange }: ReportLinks,
  seen: Set<string>
) {
  const { owners, chats, measurements } = input
  const chatIds = new Map(chats.map((chat) => [chat.sessionId, chat.chatId]))
  const turns: BotUsageTurn[] = []
  // Retained attempts without a turn affect coverage only. A window total can overlap later work.
  for (const run of input.runs.values()) {
    const key = runKey(run.id)
    const start = usageRunStart(run)
    if (run.handledInTurn || seen.has(key) || !inRange(start)) {
      continue
    }
    const bot = owners.get(key) ?? null
    const skipped = run.status.startsWith('skipped_')
    const provider = run.usage?.provider ?? 'unknown'
    const zero =
      !skipped && !run.notStarted && run.usage?.status === 'known' && run.usage.totalTokens === 0
    turns.push({
      ...identity(
        key,
        bot,
        run.chatSessionId && (chatIds.get(run.chatSessionId) ?? run.chatSessionId)
      ),
      provider,
      startedAt: start,
      endedAt: null,
      durationMs: null,
      approvalMs: null,
      trigger: run.trigger,
      queueMs: null,
      outcome: retainedOutcome(run),
      gap: skipped || run.notStarted || zero ? null : runGap(run, measurements),
      usage: zero
        ? [
            {
              day: formatLocalDay(new Date(start)),
              model: modelLabel(run.usage?.model),
              input: 0,
              cacheRead: 0,
              cacheWrite: 0,
              output: 0,
              reasoning: 0,
              total: 0,
              estimatedUsd: 0
            }
          ]
        : []
    })
  }

  for (const d of input.dispatches.values()) {
    const key = dispatchKey(d.id)
    const bot = owners.get(key)
    if (!bot || seen.has(key) || !inRange(d.startedAt)) {
      continue
    }
    turns.push({
      ...identity(key, bot, d.assignee),
      startedAt: d.startedAt,
      endedAt: d.endedAt,
      provider: 'unknown',
      durationMs: null,
      approvalMs: null,
      trigger: null,
      queueMs: null,
      outcome: d.outcome,
      gap: 'unmatched',
      usage: []
    })
  }

  return turns
}

export function buildBotRequestReport(input: UsageReportInput): BotRequestUsage {
  const { bots, from, through, measurements } = input
  const links = reportLinks(input)
  const { turns, seen, linked } = measuredTurns(input, links)
  turns.push(...retainedAttempts(input, links, seen))
  const retryGaps = new Map<string, number>()
  for (const dispatch of input.dispatches.values()) {
    const end = dispatch.retryOf ? input.dispatches.get(dispatch.retryOf)?.endedAt : null
    if (end && dispatch.startedAt >= end) {
      retryGaps.set(opaque('attempt', dispatch.id), dispatch.startedAt - end)
    }
  }
  turns.sort((a, b) => a.startedAt - b.startedAt)
  for (const turn of turns) {
    if (turn.retry && turn.attemptId) {
      turn.retryGapMs = retryGaps.get(turn.attemptId) ?? null
      retryGaps.delete(turn.attemptId)
    }
  }
  return {
    from,
    through,
    bots: bots.map((bot) => ({ id: opaque('bot', bot.id), name: bot.name })),
    turns,
    providers: (['codex', 'claude'] as const).map((provider) => {
      const { enabled, scannedAt, observed } = measurements[provider]
      return { provider, enabled, scannedAt, observed, unlinked: observed - linked[provider] }
    }),
    truncated: input.truncated || measurements.claude.truncated || measurements.codex.truncated
  }
}
