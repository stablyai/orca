import { useCallback, useEffect, useRef, useState } from 'react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Progress } from '@/components/ui/progress'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStore } from '@/store'
import {
  CONTEXT_USAGE_CRITICAL_PERCENTAGE,
  contextUsageRingReadout,
  formatContextTokenCount,
  keyContextUsageRows,
  type NativeChatContextUsageSummary
} from '../../../../../shared/native-chat/native-chat-context-usage-summary'

const RING_SIZE = 16
const RING_STROKE = 2
const RING_RADIUS = (RING_SIZE - RING_STROKE) / 2
const CONTEXT_WARNING_PERCENT = 40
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

/** Deferred rows sit outside the window, so they show tokens rather than a share of it. */
function ContextUsageRowList({
  rows,
  className
}: {
  rows: ReturnType<typeof keyContextUsageRows>
  className: string
}): React.JSX.Element {
  return (
    <ul className={cn('space-y-1 text-xs', className)}>
      {rows.map(({ key, row }) => (
        <li key={key} className="flex items-baseline justify-between gap-3">
          <span
            className={cn(
              'min-w-0 truncate',
              row.deferred ? 'text-muted-foreground' : 'text-foreground'
            )}
          >
            {row.name}
          </span>
          <span className="shrink-0 tabular-nums text-muted-foreground">
            {row.deferred ? formatContextTokenCount(row.tokens) : `${row.percentage}%`}
          </span>
        </li>
      ))}
    </ul>
  )
}

/** Composer ring for context-window usage; hover, click, tap, or Enter shows the provider's breakdown. */
export function NativeChatContextUsageRing({
  usage
}: {
  usage: NativeChatContextUsageSummary
}): React.JSX.Element {
  const t = useTranslate()
  const warningEnabled = useAppStore((state) => state.settings?.nativeChatContextWarning !== false)
  const { filled, critical, tokens } = contextUsageRingReadout(usage)
  const baseFill = warningEnabled ? Math.min(filled, CONTEXT_WARNING_PERCENT) : filled
  const warningFill = warningEnabled
    ? Math.max(Math.min(filled, CONTEXT_USAGE_CRITICAL_PERCENTAGE) - CONTEXT_WARNING_PERCENT, 0)
    : 0
  const criticalFill = warningEnabled ? Math.max(filled - CONTEXT_USAGE_CRITICAL_PERCENTAGE, 0) : 0
  const warning =
    warningEnabled && filled >= CONTEXT_WARNING_PERCENT
      ? t('components.native-chat.contextUsage.warning', 'Context usage has reached 40%')
      : null
  const percent = String(usage.percentage)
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
  const rows = keyContextUsageRows(usage.rows)
  const counted = rows.filter(({ row }) => !row.deferred)
  const deferred = rows.filter(({ row }) => row.deferred)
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
            aria-label={warning ? `${label}. ${warning}` : label}
            aria-expanded={open}
            data-native-chat-context-usage={usage.percentage}
            data-native-chat-context-usage-estimated={usage.estimated ? 'true' : undefined}
            className={cn(
              'flex size-7 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:size-11',
              !warningEnabled && critical && 'text-destructive'
            )}
            // A read-only readout: clicking it must not pull focus out of the composer.
            onMouseDown={(event) => event.preventDefault()}
            onClick={(event) => {
              // Open, never toggle: a hover already opened it, and a click must not close it.
              event.preventDefault()
              setOpen(true)
            }}
          >
            <svg
              width={RING_SIZE}
              height={RING_SIZE}
              viewBox={`0 0 ${RING_SIZE} ${RING_SIZE}`}
              aria-hidden="true"
              className="-rotate-90 overflow-visible"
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
                pathLength={100}
                strokeLinecap={warningFill > 0 ? 'butt' : 'round'}
                strokeDasharray={100}
                strokeDashoffset={100 - baseFill}
              />
              {warningFill > 0 ? (
                <circle
                  cx={RING_SIZE / 2}
                  cy={RING_SIZE / 2}
                  r={RING_RADIUS}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={RING_STROKE}
                  pathLength={100}
                  strokeDasharray={`${warningFill} 100`}
                  strokeDashoffset={-CONTEXT_WARNING_PERCENT}
                  className="text-context-warning-fill"
                />
              ) : null}
              {criticalFill > 0 ? (
                <circle
                  cx={RING_SIZE / 2}
                  cy={RING_SIZE / 2}
                  r={RING_RADIUS}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={RING_STROKE}
                  pathLength={100}
                  strokeDasharray={`${criticalFill} 100`}
                  strokeDashoffset={-CONTEXT_USAGE_CRITICAL_PERCENTAGE}
                  className="text-destructive"
                />
              ) : null}
              {warningEnabled ? (
                <rect
                  x={RING_SIZE - RING_STROKE - 0.5}
                  y={RING_SIZE / 2 - 0.5}
                  width={RING_STROKE + 1}
                  height={1}
                  transform={`rotate(${(360 * CONTEXT_WARNING_PERCENT) / 100} ${RING_SIZE / 2} ${RING_SIZE / 2})`}
                  fill="currentColor"
                  stroke={warning ? 'var(--background)' : 'none'}
                  strokeWidth={1}
                  paintOrder="stroke"
                  className="text-context-warning-fill"
                />
              ) : null}
            </svg>
          </button>
        </PopoverTrigger>
        <PopoverContent
          aria-label={label}
          side="top"
          align="end"
          sideOffset={8}
          className="w-72"
          onOpenAutoFocus={(event) => event.preventDefault()}
          // Closing on pointer leave or Escape would otherwise focus the ring and strand typing.
          onCloseAutoFocus={(event) => event.preventDefault()}
        >
          <div className="p-4">
            <div className="flex items-baseline justify-between gap-3 text-sm">
              <span className="font-medium text-foreground">
                {t('components.native-chat.contextUsage.title', 'Context')}
              </span>
              <span className="tabular-nums text-muted-foreground">
                {tokens ? `${tokens.used}/${tokens.window}` : `${percent}%`}
              </span>
            </div>
            <div className="relative mt-2">
              <Progress value={filled} aria-label={label} className="h-1.5" />
              {warningEnabled ? (
                <>
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 rounded-full transition-[clip-path] duration-300 ease-out motion-reduce:transition-none"
                    style={{
                      background: `linear-gradient(to right, transparent 0 ${CONTEXT_WARNING_PERCENT}%, var(--context-warning-fill) ${CONTEXT_WARNING_PERCENT}% ${CONTEXT_USAGE_CRITICAL_PERCENTAGE}%, var(--destructive) ${CONTEXT_USAGE_CRITICAL_PERCENTAGE}% 100%)`,
                      clipPath: `inset(0 ${100 - filled}% 0 0)`
                    }}
                  />
                  <div
                    aria-hidden="true"
                    className={cn(
                      'pointer-events-none absolute -inset-y-px w-px -translate-x-1/2 bg-context-warning-fill',
                      warning && 'ring-1 ring-popover'
                    )}
                    style={{ left: `${CONTEXT_WARNING_PERCENT}%` }}
                  />
                </>
              ) : null}
            </div>
            {warningEnabled ? (
              <p
                aria-live="polite"
                className={cn('text-xs text-context-warning', warning && 'mt-2')}
              >
                {warning}
              </p>
            ) : null}
            {counted.length > 0 ? <ContextUsageRowList rows={counted} className="mt-3" /> : null}
            {deferred.length > 0 ? (
              <div className="mt-3 border-t border-border pt-3">
                <p className="text-2xs text-muted-foreground">
                  {t(
                    'components.native-chat.contextUsage.deferredNote',
                    'Loaded on demand. Not counted in the used total.'
                  )}
                </p>
                <ContextUsageRowList rows={deferred} className="mt-2" />
              </div>
            ) : null}
            {usage.estimated ? (
              <p className="mt-3 text-2xs text-muted-foreground">
                {t(
                  'components.native-chat.contextUsage.estimated',
                  'Estimated from the last response.'
                )}
              </p>
            ) : null}
          </div>
        </PopoverContent>
      </Popover>
    </div>
  )
}
