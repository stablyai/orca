import { useState } from 'react'
import { ChevronRight, X } from 'lucide-react'
import type { BotRequestUsage, BotUsageTurn } from '#shared/agent-usage/analytics/bot-request-usage'
import { Button } from '@/components/ui/button'
import { Collapse } from '@/components/ui/collapse'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { formatSessionTime } from '../usage-formatters'
import {
  botUsageGroups,
  requestOutcome,
  selectedTurns,
  usageTotals,
  USAGE_PARTS,
  type BotUsageMode,
  type UsageSelection
} from './bot-usage-model'
import { elapsed, tokenCount, usageCost, type BotUsageLabels } from './bot-usage-labels'

type Display = {
  labels: BotUsageLabels
  names: Map<string, string>
  locale: string
}
type Group = ReturnType<typeof botUsageGroups>[number]

function short(id: string) {
  return id.slice(0, 7)
}

function Timeline({ rows, display }: { rows: BotUsageTurn[]; display: Display }) {
  const [limit, setLimit] = useState(12)
  const { labels, names, locale } = display
  return (
    <ol className="ml-3 space-y-3 border-l border-border/70 py-2 pl-4">
      {rows.slice(0, limit).map((turn) => {
        const totals = usageTotals([turn])
        const modelNames = [...new Set(turn.usage.map((row) => row.model).filter(Boolean))]
        const reasoning = turn.usage.reduce((sum, row) => sum + row.reasoning, 0)
        const details = [
          formatSessionTime(new Date(turn.startedAt).toISOString(), locale),
          turn.provider === 'unknown' ? null : turn.provider,
          ...modelNames,
          turn.chatId && `${labels.chat} ${short(turn.chatId)}`,
          turn.attemptId && `${labels.attempt} ${short(turn.attemptId)}`,
          turn.itemId && `${labels.origins.item} ${short(turn.itemId)}`,
          turn.durationMs !== null && `${labels.turnTime} ${elapsed(turn.durationMs, locale)}`,
          turn.approvalMs !== null && `${labels.approval} ${elapsed(turn.approvalMs, locale)}`,
          turn.retryGapMs !== null && `${labels.retryGap} ${elapsed(turn.retryGapMs, locale)}`,
          turn.queueMs !== null && `${labels.queue} ${elapsed(turn.queueMs, locale)}`
        ]
        return (
          <li key={turn.turnId} className="space-y-1 break-words text-xs">
            <div className="flex flex-wrap justify-between gap-x-2 gap-y-1">
              <span className="min-w-0">
                <span className="font-medium">
                  {[
                    turn.botId && names.get(turn.botId),
                    labels.origins[turn.origin],
                    turn.trigger && labels.trigger[turn.trigger],
                    turn.retry && labels.retry
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
                <span
                  className={cn(
                    'ml-2 text-muted-foreground',
                    turn.outcome === 'failed' && 'text-destructive'
                  )}
                >
                  {labels.outcome[turn.outcome]}
                </span>
              </span>
              <span className="flex flex-wrap gap-2 tabular-nums">
                {turn.gap && <span className="text-muted-foreground">{labels.gap[turn.gap]}</span>}
                {turn.usage.length > 0 && (
                  <>
                    {tokenCount(totals, locale)}
                    <span className="text-muted-foreground">{usageCost(totals, locale)}</span>
                  </>
                )}
              </span>
            </div>
            <p className="text-2xs leading-relaxed text-muted-foreground">
              {details.filter(Boolean).join(' · ')}
            </p>
            {turn.usage.length > 0 && (
              <p className="text-2xs leading-relaxed text-muted-foreground tabular-nums">
                {USAGE_PARTS.map(
                  (key) => `${labels.parts[key]} ${totals.mix[key].toLocaleString(locale)}`
                ).join(' · ')}
                {reasoning > 0 && ` · ${labels.reasoning} ${reasoning.toLocaleString(locale)}`}
              </p>
            )}
          </li>
        )
      })}
      {rows.length > limit && (
        <li>
          <Button size="sm" variant="ghost" onClick={() => setLimit(limit + 12)}>
            {labels.more}
          </Button>
        </li>
      )}
    </ol>
  )
}

function UsageGroup({
  group,
  mode,
  display
}: {
  group: Group
  mode: BotUsageMode
  display: Display
}) {
  const { labels, locale, names } = display
  const [open, setOpen] = useState(false)
  const { rows, id, totals } = group
  const first = rows[0]!
  const title =
    mode === 'schedule'
      ? labels.origins.automation
      : mode === 'chat'
        ? labels.chat
        : labels.origins[first.origin]
  const prefix = mode === 'request' ? labels.request : title
  const bot = first.botId && names.get(first.botId)
  return (
    <div className="py-1">
      <Button
        size="choice-row"
        variant="ghost-inset"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <ChevronRight className={cn('size-3.5 text-muted-foreground', open && 'rotate-90')} />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">
            {id ? [bot, title].filter(Boolean).join(' · ') : labels.origins.unassigned}
          </span>
          <span className="block truncate text-2xs text-muted-foreground">
            {[
              id && `${prefix} ${short(id)}`,
              formatSessionTime(new Date(first.startedAt).toISOString(), locale),
              mode === 'request' && id && labels.outcome[requestOutcome(rows)]
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
        </span>
        <span className="shrink-0 text-right tabular-nums">
          <span className="block font-medium">{tokenCount(totals, locale)}</span>
          <span className="block text-2xs text-muted-foreground">{usageCost(totals, locale)}</span>
        </span>
      </Button>
      <Collapse open={open}>
        {mode === 'schedule' && id ? (
          <div className="ml-3 border-l border-border/70 pl-3">
            <GroupList turns={rows} mode="request" display={display} />
          </div>
        ) : (
          <Timeline rows={rows} display={display} />
        )}
      </Collapse>
    </div>
  )
}

function GroupList({
  turns,
  mode,
  display
}: {
  turns: BotUsageTurn[]
  mode: BotUsageMode
  display: Display
}) {
  const [limit, setLimit] = useState(10)
  const groups = botUsageGroups(turns, mode)
  return (
    <div className="divide-y divide-border/60">
      {groups.slice(0, limit).map((group) => (
        <UsageGroup key={group.id ?? 'unassigned'} group={group} mode={mode} display={display} />
      ))}
      {groups.length > limit && (
        <Button size="sm" variant="ghost" onClick={() => setLimit(limit + 10)}>
          {display.labels.more}
        </Button>
      )}
    </div>
  )
}

export function BotUsageDetails({
  report,
  selection,
  labels,
  onClear
}: {
  report: BotRequestUsage
  selection: UsageSelection | null
  labels: BotUsageLabels
  onClear: () => void
}) {
  const [mode, setMode] = useState<BotUsageMode>('request')
  const t = useTranslate()
  const locale = useIntlLocale()
  const names = new Map(report.bots.map((bot) => [bot.id, bot.name]))
  const turns = selectedTurns(report.turns, selection, mode)
  const selectedBot = selection?.botId && names.get(selection.botId)
  return (
    <div className="space-y-2 border-t border-border/60 pt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ToggleGroup
          type="single"
          variant="segmented-pill"
          density="compact"
          className="max-w-full flex-wrap"
          value={mode}
          aria-label={t('stats.botUsage.group', 'Group usage')}
          onValueChange={(value) => {
            if (value === 'request' || value === 'chat' || value === 'schedule') {
              setMode(value)
            }
          }}
        >
          {(['request', 'chat', 'schedule'] as const).map((key) => (
            <ToggleGroupItem key={key} value={key}>
              {labels.modes[key]}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        {selection && (
          <Button size="sm" className="max-w-full" variant="quiet-fill" onClick={onClear}>
            <span className="truncate">
              {[
                selectedBot || labels.origins.unassigned,
                selection.part && labels.parts[selection.part]
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
            <X className="size-3.5" />
          </Button>
        )}
      </div>
      {selection && mode !== 'chat' && (
        <p className="text-xs text-muted-foreground">
          {t('stats.botUsage.related', 'Matching requests include work by other bots.')}
        </p>
      )}
      <GroupList key={mode} turns={turns} mode={mode} display={{ labels, names, locale }} />
    </div>
  )
}
