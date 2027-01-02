import { createContext, useContext, useMemo, useState } from 'react'
import {
  ChartNoAxesCombined,
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  CircleDashed,
  CircleX,
  Clock3
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { getNativeChatMessageTimeFormatter } from '#shared/native-chat/transcript/messages/native-chat-message-time'
import { NativeChatLoadedMessagesContext } from '../../tools/tasks/native-chat-launch-call-context'
import {
  modelSwitches,
  effortDirection,
  effortLevel,
  type SwitchSource,
  tierDirection,
  tierSuggestion,
  type ModelSwitch
} from './native-chat-switch-history'

export const NativeChatSwitchTurnKeys = createContext<readonly (string | undefined)[] | null>(null)

export const NativeChatSwitchSource = createContext<SwitchSource | undefined>(undefined)

export function NativeChatSwitchScope({
  messages,
  keys,
  submissions,
  agent,
  children
}: {
  messages: React.ContextType<typeof NativeChatLoadedMessagesContext>
  keys: React.ContextType<typeof NativeChatSwitchTurnKeys>
  submissions: SwitchSource['submissions'] | undefined
  agent: string
  children: React.ReactNode
}) {
  const switchSource = useMemo(
    () =>
      keys !== null && submissions?.length
        ? {
            submissions,
            agent,
            lastPrompt: messages.findLast(
              (m) =>
                m.role === 'user' &&
                !m.from &&
                !m.unsent &&
                !m.queued &&
                !m.deliveryState &&
                !m.stoppedBeforeStart &&
                !m.steers &&
                !m.agentId
            )?.id
          }
        : undefined,
    [keys, submissions, agent, messages]
  )

  return (
    <NativeChatLoadedMessagesContext value={messages}>
      <NativeChatSwitchTurnKeys value={keys}>
        <NativeChatSwitchSource value={switchSource}>{children}</NativeChatSwitchSource>
      </NativeChatSwitchTurnKeys>
    </NativeChatLoadedMessagesContext>
  )
}
const colors = [
  'text-chart-2',
  'text-callout-important',
  'text-agent-done',
  'text-agent-question',
  'text-callout-note'
]

function TestResults({ row, time }: { row: ModelSwitch; time: string | null }) {
  const { checks } = row
  const t = useTranslate()
  const statuses = {
    failed: t('components.native-chat.switchHistory.failed', 'Test command failed'),
    running: t('components.native-chat.switchHistory.running', 'Test running'),
    unknown: t('components.native-chat.switchHistory.unknown', 'Result unconfirmed'),
    passed: t('components.native-chat.switchHistory.passed', 'Test command succeeded'),
    none: t('components.native-chat.switchHistory.none', 'No test recorded')
  }
  const suggestion = time ? tierSuggestion(row) : null
  const effortHint = row.to.effort && suggestion
  const tip =
    effortHint === 'higher'
      ? t(
          'components.native-chat.switchHistory.raiseEffort',
          'For the {{time}} step, try one effort level higher.',
          { time }
        )
      : effortHint === 'lower'
        ? t(
            'components.native-chat.switchHistory.reduceEffort',
            'For the {{time}} step, try one effort level lower.',
            { time }
          )
        : suggestion === 'higher'
          ? t(
              'components.native-chat.switchHistory.tryHigher',
              'For the {{time}} step, try one tier higher.',
              { time }
            )
          : suggestion === 'lower'
            ? t(
                'components.native-chat.switchHistory.tryLower',
                'For the {{time}} step, try one tier lower.',
                { time }
              )
            : null
  return (
    <div aria-live="polite" className="space-y-1 border-t px-4 py-3">
      <ol className="scrollbar-sleek max-h-28 space-y-1 overflow-y-auto overscroll-contain">
        {(checks.length ? checks : [null]).map((check) => {
          const result = check?.result ?? 'none'
          const Icon =
            result === 'failed'
              ? CircleX
              : result === 'running'
                ? Clock3
                : result === 'passed'
                  ? CircleCheck
                  : CircleDashed
          return (
            <li key={check?.id ?? 'none'} className="flex items-start gap-2">
              <Icon
                aria-hidden
                className={cn(
                  'mt-0.5 size-4 shrink-0',
                  result === 'failed'
                    ? 'text-destructive'
                    : result === 'passed'
                      ? 'text-status-success'
                      : 'text-muted-foreground'
                )}
              />
              <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-sm font-medium">
                {statuses[result]}
                {check && (
                  <code className="text-2xs font-normal text-muted-foreground">{check.name}</code>
                )}
              </div>
            </li>
          )
        })}
      </ol>
      {tip && <p className="ps-6 text-xs text-muted-foreground">{tip}</p>}
    </div>
  )
}

function SwitchPanel({
  messageId,
  turnKeys,
  fromPrompt
}: {
  messageId: string
  turnKeys: readonly (string | undefined)[]
  fromPrompt: boolean
}) {
  const t = useTranslate()
  const locale = useIntlLocale()
  const messages = useContext(NativeChatLoadedMessagesContext)
  const source = useContext(NativeChatSwitchSource)
  const history = useMemo(
    () => modelSwitches(messages, turnKeys, source),
    [messages, turnKeys, source]
  )
  const [selectedId, select] = useState(messageId)
  const exact = history.findIndex((row) => row.id === selectedId)
  const index = fromPrompt && exact === -1 ? history.length - 1 : exact
  const selected = history[index]
  if (!selected) {
    return (
      <p className="p-4 text-sm">
        {fromPrompt
          ? t(
              'components.native-chat.switchHistory.noChanges',
              'No model or effort changes recorded'
            )
          : t('components.native-chat.switchHistory.unavailable', 'Switch outside loaded history')}
      </p>
    )
  }
  const formatter = getNativeChatMessageTimeFormatter(locale)
  const clock = new Intl.DateTimeFormat(locale, {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  })
  const first = Math.max(0, Math.min(index - 2, history.length - 5))
  const visible = history.slice(first, first + 5)
  const palette = new Map<string, string>()
  for (const row of history) {
    for (const model of [row.from, row.to]) {
      if (!palette.has(model.id)) {
        palette.set(model.id, colors[palette.size % colors.length]!)
      }
    }
  }
  const when = (row: ModelSwitch) => {
    const time = row.at === null ? null : new Date(row.at)
    return time && !Number.isNaN(time.getTime()) ? time : null
  }
  const date = when(selected)
  const effortMode = history.some((r) => r.from.effort || r.to.effort)
  const levels = [
    t('components.native-chat.switchHistory.lowest', 'Lowest'),
    t('components.native-chat.switchHistory.low', 'Low'),
    t('components.native-chat.switchHistory.medium', 'Medium'),
    t('components.native-chat.switchHistory.high', 'High'),
    t('components.native-chat.switchHistory.highest', 'Highest')
  ]
  const unknown = t('components.native-chat.switchHistory.effortUnknown', 'Unknown')
  const showUnknown = effortMode && visible.some((r) => !r.from.effort || !r.to.effort)
  const levelLabel = (m: ModelSwitch['to']) => levels[effortLevel(m) ?? -1] ?? unknown
  const describe = (m: ModelSwitch['to']) =>
    effortMode ? `${m.label} · ${levelLabel(m)}` : m.label
  const modelDot = (id: string) => (
    <span
      aria-hidden
      className={cn('me-1.5 inline-block size-2 rounded-full bg-current', palette.get(id))}
    />
  )
  const sameModel = selected.from.id === selected.to.id
  const movement = effortMode
    ? sameModel
      ? effortDirection(selected)
      : 0
    : tierDirection(selected)
  const tier = effortMode
    ? [
        t('components.native-chat.switchHistory.effort', 'Reasoning effort'),
        [selected.from.effort ?? unknown, selected.to.effort ?? unknown].join(
          sameModel ? ' → ' : ' / '
        )
      ].join(' · ')
    : movement > 0
      ? t('components.native-chat.switchHistory.up', 'Higher tier')
      : movement < 0
        ? t('components.native-chat.switchHistory.down', 'Lower tier')
        : null
  return (
    <>
      <div className="flex items-center gap-1 px-3 pt-3">
        <h3 className="me-auto ps-1 text-sm font-semibold">
          {effortMode
            ? t('components.native-chat.switchHistory.modelEffort', 'Model & effort')
            : t('components.native-chat.switchHistory.title', 'Model switches')}
        </h3>
        <Button
          type="button"
          variant="ghost-inset"
          size="icon-xs"
          aria-label={t('components.native-chat.switchHistory.previous', 'Previous switch')}
          disabled={!index}
          onClick={() => select(history[index - 1]!.id)}
        >
          <ChevronLeft aria-hidden />
        </Button>
        <span className="text-2xs text-muted-foreground tabular-nums">
          {index + 1} / {history.length}
        </span>
        <Button
          type="button"
          variant="ghost-inset"
          size="icon-xs"
          aria-label={t('components.native-chat.switchHistory.next', 'Next switch')}
          disabled={index === history.length - 1}
          onClick={() => select(history[index + 1]!.id)}
        >
          <ChevronRight aria-hidden />
        </Button>
      </div>
      <div className="px-4 pt-2 pb-3">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
          <span className="min-w-0 wrap-anywhere text-muted-foreground">
            {modelDot(selected.from.id)}
            {describe(selected.from)}
          </span>
          <span aria-hidden className="text-muted-foreground">
            {movement > 0 ? '↗' : movement < 0 ? '↘' : '→'}
          </span>
          <span className="min-w-0 font-semibold wrap-anywhere">
            {modelDot(selected.to.id)}
            {describe(selected.to)}
          </span>
        </div>
        <div className="mt-1 text-xs text-muted-foreground">
          {date ? (
            <time dateTime={date.toISOString()}>{formatter.formatDated(date)}</time>
          ) : (
            t('components.native-chat.switchHistory.noTime', 'Time unknown')
          )}
          {tier && <> · {tier}</>}
        </div>
      </div>
      <div className="mx-4 mb-3 flex" dir="ltr">
        {effortMode && (
          <div aria-hidden className="me-2 flex shrink-0 flex-col text-2xs text-muted-foreground">
            {levels
              .toReversed()
              .concat(showUnknown ? [unknown] : [])
              .map((level) => (
                <span className="flex h-5 items-center" key={level}>
                  {level}
                </span>
              ))}
          </div>
        )}
        {visible.map((row, i) => {
          const prev = visible[i - 1]
          const next = visible[i + 1]
          const split = (a: ModelSwitch, b: ModelSwitch) =>
            b.gap ||
            a.to.id !== b.from.id ||
            (effortMode
              ? !a.to.effort || a.to.effort !== b.from.effort
              : !!tierDirection(a) !== !!tierDirection(b))
          const gapBefore = prev && split(prev, row)
          const gapAfter = next && split(row, next)
          const active = selected === row
          const at = when(row)
          const chartHeight = effortMode ? (showUnknown ? 120 : 100) : 62
          const position = (m: ModelSwitch['to']) =>
            effortMode
              ? 90 - (effortLevel(m) ?? -1) * 20
              : tierDirection(row)
                ? 52 - (m.tier ?? 1.5) * 14
                : 31
          const start = position(row.from)
          const end = position(row.to)
          const missingEffort = effortMode && (!row.from.effort || !row.to.effort)
          const modelChange = effortMode && !missingEffort && row.from.id !== row.to.id
          const bend = Math.sign(end - start) * 4
          return (
            <Button
              key={row.id}
              size="inline"
              type="button"
              variant="ghost-inset"
              aria-pressed={active}
              aria-label={[
                at && formatter.formatDated(at),
                describe(row.from),
                '→',
                describe(row.to)
              ]
                .filter(Boolean)
                .join(' ')}
              onClick={() => select(row.id)}
              className="h-auto min-w-0 flex-1"
            >
              <span
                className={cn(
                  'relative flex w-full min-w-0 flex-col items-center rounded-md pb-1 text-2xs',
                  active
                    ? 'bg-muted/80 font-medium text-foreground'
                    : 'font-normal text-muted-foreground'
                )}
              >
                <svg
                  aria-hidden
                  viewBox={`0 0 100 ${chartHeight}`}
                  preserveAspectRatio="none"
                  className="size-full"
                  style={{ height: `${chartHeight / 16}rem` }}
                >
                  {effortMode &&
                    levels.map((level, k) => (
                      <path
                        key={level}
                        d={`M 0 ${10 + 20 * k} H 100`}
                        className="text-border"
                        stroke="currentColor"
                        strokeDasharray="3 4"
                        vectorEffect="non-scaling-stroke"
                      />
                    ))}
                  {modelChange && (
                    <path
                      d={`M 24 ${start} L 50 ${end}`}
                      className="text-muted-foreground"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeOpacity="0.8"
                      strokeDasharray="3 4"
                      strokeLinecap="round"
                      vectorEffect="non-scaling-stroke"
                    />
                  )}
                  <path
                    d={
                      missingEffort || modelChange
                        ? `M ${gapBefore ? 8 : 0} ${start} H ${modelChange ? 24 : 39}`
                        : `M ${gapBefore ? 8 : 0} ${start} H 44 Q 50 ${start} 50 ${start + bend} V ${end}`
                    }
                    strokeDasharray={effortMode && !row.from.effort ? '3 3' : undefined}
                    vectorEffect="non-scaling-stroke"
                    stroke="currentColor"
                    strokeWidth="2"
                    fill="none"
                    className={palette.get(row.from.id)}
                  />
                  <path
                    d={`M 50 ${end} H ${gapAfter ? 92 : 100}`}
                    strokeDasharray={effortMode && !row.to.effort ? '3 3' : undefined}
                    vectorEffect="non-scaling-stroke"
                    stroke="currentColor"
                    strokeWidth="2"
                    className={palette.get(row.to.id)}
                  />
                </svg>
                <span
                  aria-hidden
                  className={cn(
                    'absolute left-1/2 size-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-current ring-2 ring-popover',
                    palette.get(row.to.id),
                    active && 'size-2.5 ring-4 ring-current/15'
                  )}
                  style={{ top: `${end / 16}rem` }}
                />
                <span className="max-w-full truncate tabular-nums">
                  {at ? clock.format(at) : '—'}
                </span>
              </span>
            </Button>
          )
        })}
      </div>
      {effortMode && (
        <p className="mx-4 mb-2 text-2xs text-muted-foreground">
          {t(
            'components.native-chat.switchHistory.relative',
            'Gray dashes mark model switches. Compare effort within a model.'
          )}
        </p>
      )}
      <TestResults row={selected} time={date ? clock.format(date) : null} />
    </>
  )
}

export function NativeChatSwitchHistory({
  messageId,
  fromPrompt = false
}: {
  messageId: string
  fromPrompt?: boolean
}) {
  const t = useTranslate()
  const keys = useContext(NativeChatSwitchTurnKeys)
  const source = useContext(NativeChatSwitchSource)
  const title = fromPrompt
    ? t(
        'components.native-chat.switchHistory.viewEffort',
        'View model and reasoning effort history'
      )
    : t('components.native-chat.switchHistory.open', 'Model switches and tests in loaded turns')
  if (!keys || (fromPrompt && source?.lastPrompt !== messageId)) {
    return null
  }
  return (
    <Popover>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="chat-tool"
              size="icon-xs"
              className="align-middle"
              aria-label={title}
            >
              <ChartNoAxesCombined aria-hidden className="size-3.5" />
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent>{title}</TooltipContent>
      </Tooltip>
      <PopoverContent
        aria-label={title}
        tone="panel"
        wheelScroll
        collisionPadding={8}
        align="end"
        className="flex max-h-(--radix-popover-content-available-height) w-92 max-w-[calc(100vw-1rem)] flex-col"
      >
        <div className="scrollbar-sleek min-h-0 overflow-y-auto overscroll-contain">
          <SwitchPanel messageId={messageId} turnKeys={keys} fromPrompt={fromPrompt} />
        </div>
      </PopoverContent>
    </Popover>
  )
}
