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
import { NativeChatSwitchChart, switchTime } from './NativeChatSwitchChart'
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

const NativeChatSwitchTurnKeys = createContext<readonly (string | undefined)[] | null>(null)

const NativeChatSwitchSource = createContext<SwitchSource | undefined>(undefined)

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
  const date = switchTime(selected)
  const effortMode = history.some((r) => r.from.effort || r.to.effort)
  const levels = [
    t('components.native-chat.switchHistory.lowest', 'Lowest'),
    t('components.native-chat.switchHistory.low', 'Low'),
    t('components.native-chat.switchHistory.medium', 'Medium'),
    t('components.native-chat.switchHistory.high', 'High'),
    t('components.native-chat.switchHistory.highest', 'Highest')
  ]
  const unknown = t('components.native-chat.switchHistory.effortUnknown', 'Unknown')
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
      <NativeChatSwitchChart
        visible={visible}
        selected={selected}
        select={select}
        palette={palette}
        levels={effortMode ? levels : []}
        unknown={unknown}
        describe={describe}
        clock={clock}
        formatter={formatter}
      />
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
