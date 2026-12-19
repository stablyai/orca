import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { formatSessionCost, formatSessionWallClock, useSessionNow } from './session-metrics'
import {
  contextUsageRingReadout,
  contextUsageRowGroup,
  formatContextTokenCount,
  keyContextUsageRows,
  type NativeChatContextUsageSummary
} from '#shared/native-chat/native-chat-context-usage-summary'

const RING_SIZE = 16
const RING_STROKE = 2
const RING_RADIUS = (RING_SIZE - RING_STROKE) / 2
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS
/** Long enough that a pointer crossing the ring toward dictation doesn't flash the card. */
const HOVER_OPEN_DELAY_MS = 150
/** Long enough for the pointer to cross the gap between the ring and the card. */
const HOVER_CLOSE_DELAY_MS = 100

/** Card open state where only mouse hover waits, to open and to close; any explicit change drops a pending hover. */
function useContextCardOpen(): {
  open: boolean
  setOpen: (next: boolean) => void
  setOpenAfterHover: (next: boolean) => void
} {
  const [open, setOpenState] = useState(false)
  const cancelPendingHover = useRef<(() => void) | null>(null)
  const dropPendingHover = useCallback((): void => {
    cancelPendingHover.current?.()
    cancelPendingHover.current = null
  }, [])
  useEffect(() => dropPendingHover, [dropPendingHover])
  const setOpen = useCallback(
    (next: boolean): void => {
      dropPendingHover()
      setOpenState(next)
    },
    [dropPendingHover]
  )
  const setOpenAfterHover = useCallback(
    (next: boolean): void => {
      dropPendingHover()
      // The card isn't mounted yet, so its own Escape handling can't cancel a pending open.
      const onKeyDown = (event: KeyboardEvent): void => {
        if (event.key === 'Escape') {
          dropPendingHover()
        }
      }
      const timer = setTimeout(
        () => setOpen(next),
        next ? HOVER_OPEN_DELAY_MS : HOVER_CLOSE_DELAY_MS
      )
      document.addEventListener('keydown', onKeyDown, true)
      cancelPendingHover.current = () => {
        clearTimeout(timer)
        document.removeEventListener('keydown', onKeyDown, true)
      }
    },
    [dropPendingHover, setOpen]
  )
  return { open, setOpen, setOpenAfterHover }
}

/** Keyed by the provider's stable row id; unknown or missing ids show the provider's name. */
const CATEGORY_LABELS = new Map<string, (t: Translate) => string>([
  [
    'system_prompt',
    (t) => t('components.native-chat.contextUsage.categories.systemPrompt', 'System prompt')
  ],
  [
    'system_tools',
    (t) => t('components.native-chat.contextUsage.categories.systemTools', 'System tools')
  ],
  [
    'system_tools_deferred',
    (t) => t('components.native-chat.contextUsage.categories.systemTools', 'System tools')
  ],
  ['mcp_tools', (t) => t('components.native-chat.contextUsage.categories.mcpTools', 'MCP tools')],
  [
    'mcp_tools_deferred',
    (t) => t('components.native-chat.contextUsage.categories.mcpTools', 'MCP tools')
  ],
  [
    'mcp_instructions',
    (t) => t('components.native-chat.contextUsage.categories.mcpInstructions', 'MCP instructions')
  ],
  [
    'custom_agents',
    (t) => t('components.native-chat.contextUsage.categories.customAgents', 'Custom agents')
  ],
  [
    'memory_files',
    (t) => t('components.native-chat.contextUsage.categories.memoryFiles', 'Memory files')
  ],
  ['skills', (t) => t('components.native-chat.contextUsage.categories.skills', 'Skills')],
  ['messages', (t) => t('components.native-chat.contextUsage.categories.messages', 'Messages')],
  [
    'autocompact_buffer',
    (t) =>
      t('components.native-chat.contextUsage.categories.autocompactBuffer', 'Autocompact buffer')
  ],
  [
    'compact_buffer',
    (t) => t('components.native-chat.contextUsage.categories.compactBuffer', 'Compact buffer')
  ],
  ['free_space', (t) => t('components.native-chat.contextUsage.categories.freeSpace', 'Free space')]
])

const CATEGORY_COLORS = new Map<string, string>([
  ['messages', 'bg-context-usage-1'],
  ['system_tools', 'bg-context-usage-2'],
  ['skills', 'bg-context-usage-3'],
  ['memory_files', 'bg-context-usage-4'],
  ['custom_agents', 'bg-context-usage-5'],
  ['system_prompt', 'bg-context-usage-6'],
  ['mcp_tools', 'bg-context-usage-7'],
  ['mcp_instructions', 'bg-context-usage-8']
])
const RESERVED_FILL =
  'bg-[repeating-linear-gradient(135deg,color-mix(in_srgb,var(--popover-foreground)_55%,transparent)_0_2px,transparent_2px_4px)]'
/** Below this share a gap would hide the segment itself. */
const SEGMENT_GAP_MIN_PERCENTAGE = 2

type KeyedRow = ReturnType<typeof keyContextUsageRows>[number]

function rowColor(row: KeyedRow['row']): string {
  return (row.id ? CATEGORY_COLORS.get(row.id) : undefined) ?? 'bg-muted-foreground'
}

/** Deferred rows sit outside the window, so they show tokens and match no bar segment. */
function ContextUsageRowList({
  rows,
  swatch,
  muted = false
}: {
  rows: readonly KeyedRow[]
  swatch?: (row: KeyedRow['row']) => string
  muted?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <ul className={cn('space-y-1 text-xs', muted && 'text-muted-foreground')}>
      {rows.map(({ key, row }) => {
        const name = (row.id ? CATEGORY_LABELS.get(row.id)?.(t) : undefined) ?? row.name
        return (
          <li key={key} className="flex items-center gap-2">
            {swatch ? (
              <span aria-hidden className={cn('size-2 shrink-0 rounded-xs', swatch(row))} />
            ) : null}
            <span className="min-w-0 flex-1 truncate" title={name}>
              {name}
            </span>
            <span className="shrink-0 tabular-nums">
              {row.deferred ? formatContextTokenCount(row.tokens) : `${row.percentage}%`}
            </span>
          </li>
        )
      })}
    </ul>
  )
}

function contextUsageSource(usage: NativeChatContextUsageSummary, t: Translate): string {
  if (usage.estimated) {
    return t('components.native-chat.contextUsage.estimated', 'Estimated from the last response.')
  }
  return usage.reportedModel
    ? t('components.native-chat.contextUsage.reportedFor', 'Last reported for {{model}}', {
        model: usage.reportedModel
      })
    : t('components.native-chat.contextUsage.unknownModel', 'Last reported usage (model unknown)')
}

function ContextUsageCard({
  usage,
  label,
  source,
  percent,
  scrollerRef
}: {
  usage: NativeChatContextUsageSummary
  label: string
  source: string
  percent: string
  scrollerRef: RefObject<HTMLDivElement | null>
}): React.JSX.Element {
  const t = useTranslate()
  const { filled, critical, tokens } = contextUsageRingReadout(usage)
  const rows = keyContextUsageRows(usage.rows)
  const inGroup = (group: ReturnType<typeof contextUsageRowGroup>): KeyedRow[] =>
    rows.filter(({ row }) => contextUsageRowGroup(row) === group)
  const used = inGroup('used')
  const reserved = inGroup('reserved')
  const open = [...reserved, ...inGroup('free')]
  const deferred = inGroup('deferred')
  const { windowTokens } = usage
  const share = (row: KeyedRow['row']): string => `${(row.tokens / (windowTokens || 1)) * 100}%`
  // Categories without a color of their own share one gray, so they sit together at the end.
  const segments = [
    ...used.filter(({ row }) => row.id && CATEGORY_COLORS.has(row.id)),
    ...used.filter(({ row }) => !row.id || !CATEGORY_COLORS.has(row.id))
  ]
  return (
    <>
      <div className="shrink-0 px-4 pt-4 last:pb-4">
        <div className="flex items-baseline justify-between gap-3 text-sm">
          <span className="min-w-0 truncate font-medium">
            {t('components.native-chat.contextUsage.title', 'Context')}
          </span>
          <span className="flex shrink-0 items-baseline gap-2 tabular-nums">
            {tokens ? (
              <span className="text-xs text-muted-foreground">
                {`${tokens.used} / ${tokens.window}`}
              </span>
            ) : null}
            <span className={cn('font-semibold', critical && 'text-destructive')}>{percent}%</span>
          </span>
        </div>
        <div
          role="progressbar"
          aria-label={label}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={filled}
          aria-valuetext={`${percent}%`}
          className="mt-2.5 flex h-2.5 overflow-hidden rounded-xs bg-popover-foreground/10"
        >
          {windowTokens && used.length > 0 ? (
            segments.map(({ key, row }) => (
              <span
                key={key}
                className={cn(
                  'shrink-0',
                  rowColor(row),
                  row.percentage > SEGMENT_GAP_MIN_PERCENTAGE &&
                    'border-r-2 border-transparent bg-clip-padding'
                )}
                style={{ width: share(row) }}
              />
            ))
          ) : (
            <span className="shrink-0 bg-primary" style={{ width: `${filled}%` }} />
          )}
          {windowTokens && reserved.length > 0 ? (
            <span
              className={cn('ml-auto shrink-0', RESERVED_FILL)}
              style={{
                width: `${(reserved.reduce((sum, { row }) => sum + row.tokens, 0) / windowTokens) * 100}%`
              }}
            />
          ) : null}
        </div>
      </div>
      <div
        ref={scrollerRef}
        className="scrollbar-sleek min-h-0 overflow-x-hidden overflow-y-auto overscroll-contain focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none"
      >
        {/* As wide as the card, so a scrollbar covers padding instead of shifting the values. */}
        <div className="w-[100cqi]">
          <p className="px-4 pt-3 text-2xs wrap-anywhere text-muted-foreground last:pb-4">
            {source}
          </p>
          {used.length > 0 ? (
            <div className="px-4 pt-3 last:pb-4">
              <ContextUsageRowList rows={used} swatch={rowColor} />
            </div>
          ) : null}
          {open.length > 0 ? (
            <div className="px-4 pt-3 last:pb-4">
              <ContextUsageRowList
                rows={open}
                muted
                swatch={(row) =>
                  contextUsageRowGroup(row) === 'free' ? 'bg-popover-foreground/15' : RESERVED_FILL
                }
              />
            </div>
          ) : null}
          {deferred.length > 0 ? (
            <div className="mt-3 bg-popover-foreground/6 px-4 py-3 last:pb-4">
              <p className="mb-1 text-2xs text-muted-foreground">
                {t('components.native-chat.contextUsage.onDemand', 'On demand, not counted')}
              </p>
              <ContextUsageRowList rows={deferred} />
            </div>
          ) : null}
        </div>
      </div>
    </>
  )
}

/** The card opens without taking focus, so the ring's own scroll keys move it. */
function scrollCardByKey(
  event: React.KeyboardEvent<HTMLButtonElement>,
  scroller: HTMLDivElement | null
): void {
  if (!scroller || event.altKey || event.ctrlKey || event.metaKey) {
    return
  }
  const distances = new Map([
    ['ArrowDown', 40],
    ['ArrowUp', -40],
    ['PageDown', scroller.clientHeight],
    ['PageUp', -scroller.clientHeight],
    ['End', scroller.scrollHeight],
    ['Home', -scroller.scrollHeight]
  ])
  const distance = distances.get(event.key)
  if (distance !== undefined) {
    event.preventDefault()
    scroller.scrollTop += distance
  }
}

/** Composer ring for context-window usage; hover, click, tap, or Enter shows the provider's breakdown. */
export function NativeChatContextUsageRing({
  usage
}: {
  usage: NativeChatContextUsageSummary
}): React.JSX.Element {
  const t = useTranslate()
  const { filled, critical, tokens } = contextUsageRingReadout(usage)
  const percent = String(Math.round(usage.percentage * 10) / 10)
  const source = contextUsageSource(usage, t)
  const label = tokens
    ? t(
        'components.native-chat.contextUsage.label',
        'Context {{used}} of {{window}} tokens, {{percent}}% used',
        { ...tokens, percent }
      )
    : t('components.native-chat.contextUsage.percentLabel', 'Context {{percent}}% used', {
        percent
      })
  const { open, setOpen, setOpenAfterHover } = useContextCardOpen()
  const cardScroller = useRef<HTMLDivElement>(null)
  const hasCost = usage.sessionCostUsd !== undefined
  const hasStartedAt = usage.sessionStartedAt !== undefined
  const nowMs = useSessionNow(hasStartedAt)
  const costText = hasCost ? formatSessionCost(usage.sessionCostUsd!) : null
  const wallClockText = hasStartedAt ? formatSessionWallClock(usage.sessionStartedAt!, nowMs) : null
  const inlineMetrics = [costText, wallClockText].filter(Boolean).join(' · ')
  const accessibleLabel = inlineMetrics ? `${label}, ${inlineMetrics}` : label
  return (
    <div
      className="flex"
      // Only mouse hover drives delays; touch leaves before click, and portal entry must cancel pending close.
      onPointerEnter={(event) => {
        if (event.pointerType === 'mouse') {
          setOpenAfterHover(true)
        }
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === 'mouse') {
          setOpenAfterHover(false)
        }
      }}
      onContextMenu={() => setOpen(false)}
    >
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={accessibleLabel}
            aria-description={source}
            aria-expanded={open}
            data-native-chat-context-usage={usage.percentage}
            data-native-chat-context-usage-estimated={usage.estimated ? 'true' : undefined}
            className={cn(
              'flex h-7 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:h-11',
              inlineMetrics ? 'gap-1.5 px-1.5 pointer-coarse:px-2.5' : 'w-7 pointer-coarse:w-11',
              critical && 'text-destructive'
            )}
            // A read-only readout: clicking it must not pull focus out of the composer.
            onMouseDown={(event) => event.preventDefault()}
            onClick={(event) => {
              // Open, never toggle: a hover already opened it, and a click must not close it.
              event.preventDefault()
              setOpen(true)
            }}
            onKeyDown={(event) => scrollCardByKey(event, cardScroller.current)}
          >
            <svg
              width={RING_SIZE}
              height={RING_SIZE}
              viewBox={`0 0 ${RING_SIZE} ${RING_SIZE}`}
              aria-hidden="true"
              className="-rotate-90"
            >
              <circle
                cx={RING_SIZE / 2}
                cy={RING_SIZE / 2}
                r={RING_RADIUS}
                fill="none"
                stroke="currentColor"
                strokeWidth={RING_STROKE}
                className="opacity-25"
              />
              <circle
                cx={RING_SIZE / 2}
                cy={RING_SIZE / 2}
                r={RING_RADIUS}
                fill="none"
                stroke="currentColor"
                strokeWidth={RING_STROKE}
                strokeLinecap="round"
                strokeDasharray={RING_CIRCUMFERENCE}
                strokeDashoffset={RING_CIRCUMFERENCE * (1 - filled / 100)}
              />
            </svg>
            {inlineMetrics ? (
              <span className="text-2xs tabular-nums whitespace-nowrap">{inlineMetrics}</span>
            ) : null}
          </button>
        </PopoverTrigger>
        <PopoverContent
          aria-label={label}
          side="top"
          align="end"
          sideOffset={8}
          collisionPadding={8}
          wheelScroll
          className="@container flex max-h-[min(26rem,var(--radix-popover-content-available-height))] w-72 max-w-(--radix-popover-content-available-width) flex-col"
          onOpenAutoFocus={(event) => event.preventDefault()}
          // Closing on pointer leave or Escape would otherwise focus the ring and strand typing.
          onCloseAutoFocus={(event) => event.preventDefault()}
        >
          <ContextUsageCard
            usage={usage}
            label={label}
            source={source}
            percent={percent}
            scrollerRef={cardScroller}
          />
          {costText || wallClockText ? (
            <div className="border-t border-border px-4 py-2 text-xs space-y-1 shrink-0">
              {costText ? (
                <div className="flex items-baseline justify-between gap-3">
                  <span className="text-muted-foreground">
                    {t('components.native-chat.contextUsage.sessionCost', 'Session cost')}
                  </span>
                  <span className="tabular-nums text-foreground">{costText}</span>
                </div>
              ) : null}
              {wallClockText ? (
                <div className="flex items-baseline justify-between gap-3">
                  <span className="text-muted-foreground">
                    {t('components.native-chat.contextUsage.sessionTime', 'Session time')}
                  </span>
                  <span className="tabular-nums text-foreground">{wallClockText}</span>
                </div>
              ) : null}
            </div>
          ) : null}
        </PopoverContent>
      </Popover>
    </div>
  )
}
