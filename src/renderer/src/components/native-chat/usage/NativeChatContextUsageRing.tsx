import { useCallback, useEffect, useRef, useState } from 'react'
import type { AgentSessionLiveSpend } from '#shared/agent-session/conversation-context/agent-session-context-usage'
import { formatSwitchCostUsd } from '#shared/native-chat/model-switch-cost'
import { Badge } from '@/components/ui/badge'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Progress } from '@/components/ui/progress'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  contextUsageRingReadout,
  formatContextTokenCount,
  keyContextUsageRows,
  type NativeChatContextUsageSummary
} from '../../../../../shared/native-chat/native-chat-context-usage-summary'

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
    (t) =>
      t(
        'components.native-chat.contextUsage.categories.deferredSystemTools',
        'System tools (deferred)'
      )
  ],
  ['mcp_tools', (t) => t('components.native-chat.contextUsage.categories.mcpTools', 'MCP tools')],
  [
    'mcp_tools_deferred',
    (t) =>
      t('components.native-chat.contextUsage.categories.deferredMcpTools', 'MCP tools (deferred)')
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

/** Deferred rows sit outside the window, so they show tokens rather than a share of it. */
function ContextUsageRowList({
  rows,
  className
}: {
  rows: ReturnType<typeof keyContextUsageRows>
  className: string
}): React.JSX.Element {
  const t = useTranslate()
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
            {(row.id ? CATEGORY_LABELS.get(row.id)?.(t) : undefined) ?? row.name}
          </span>
          <span className="shrink-0 tabular-nums text-muted-foreground">
            {row.deferred ? formatContextTokenCount(row.tokens) : `${row.percentage}%`}
          </span>
        </li>
      ))}
    </ul>
  )
}

function billingKindLabel(spend: AgentSessionLiveSpend, t: Translate): string {
  switch (spend.billingKind) {
    case 'api_key':
      return t('components.native-chat.contextUsage.billingApiKey', 'API key')
    case 'subscription':
      return t('components.native-chat.contextUsage.billingSubscription', 'Subscription')
    case 'unknown':
      return t('components.native-chat.contextUsage.billingUnknown', 'Billing unknown')
  }
}

function compactSpendTriggerText(spend: AgentSessionLiveSpend, t: Translate): string {
  const requests = t('components.native-chat.contextUsage.shortRequestCount', '{{count}} req', {
    count: spend.requestCount
  })
  if (spend.billingKind === 'subscription') {
    return `${t('components.native-chat.contextUsage.shortSubscription', 'Plan')} · ${requests}`
  }
  if (spend.costUsd !== null) {
    return `${formatSwitchCostUsd(spend.costUsd)} · ${requests}`
  }
  return `${requests} · ${t('components.native-chat.contextUsage.costShortUnavailable', 'cost n/a')}`
}

function SessionSpendSection({ spend }: { spend: AgentSessionLiveSpend }): React.JSX.Element {
  const t = useTranslate()
  const hasCacheOrTokenBreakdown =
    spend.cacheReadTokens > 0 ||
    spend.cacheWriteTokens > 0 ||
    spend.inputTokens > 0 ||
    spend.outputTokens > 0
  return (
    <div className="mt-3 space-y-1.5 border-t border-border pt-3 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium text-foreground">
          {t('components.native-chat.contextUsage.sessionSpendTitle', 'Session spend')}
        </span>
        <Badge variant="outline" className="text-3xs">
          {billingKindLabel(spend, t)}
        </Badge>
      </div>
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-muted-foreground">
          {t('components.native-chat.contextUsage.runningCostLabel', 'Running cost')}
        </span>
        <span className="tabular-nums text-foreground">
          {spend.billingKind === 'subscription' && (spend.costUsd === null || spend.costUsd === 0)
            ? t('components.native-chat.contextUsage.includedInPlan', 'Included in plan')
            : spend.costUsd !== null
              ? formatSwitchCostUsd(spend.costUsd)
              : t('components.native-chat.contextUsage.costUnavailable', 'Unavailable')}
        </span>
      </div>
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-muted-foreground">
          {t('components.native-chat.contextUsage.requestsLabel', 'Requests')}
        </span>
        <span className="tabular-nums text-muted-foreground">{spend.requestCount}</span>
      </div>
      {hasCacheOrTokenBreakdown ? (
        <>
          <div className="flex items-baseline justify-between gap-3">
            <span className="text-muted-foreground">
              {t('components.native-chat.contextUsage.cacheReadLabel', 'Cache read')}
            </span>
            <span className="tabular-nums text-muted-foreground">
              {formatContextTokenCount(spend.cacheReadTokens)}
            </span>
          </div>
          <div className="flex items-baseline justify-between gap-3">
            <span className="text-muted-foreground">
              {t('components.native-chat.contextUsage.cacheWriteLabel', 'Cache write')}
            </span>
            <span className="tabular-nums text-muted-foreground">
              {formatContextTokenCount(spend.cacheWriteTokens)}
            </span>
          </div>
        </>
      ) : null}
      {spend.costUsd === null && spend.billingKind !== 'subscription' ? (
        <p className="text-2xs text-muted-foreground">
          {t(
            'components.native-chat.contextUsage.pricingUnavailableNote',
            'Pricing is unavailable for this model; showing observed requests and tokens.'
          )}
        </p>
      ) : null}
    </div>
  )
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
  const liveSpend =
    usage.sessionSpend && usage.sessionSpend.requestCount > 0 ? usage.sessionSpend : null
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
            aria-label={label}
            aria-expanded={open}
            data-native-chat-context-usage={usage.percentage}
            data-native-chat-context-usage-estimated={usage.estimated ? 'true' : undefined}
            className={cn(
              'flex h-7 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:h-11',
              liveSpend ? 'gap-1.5 px-1.5' : 'w-7 pointer-coarse:w-11',
              critical && 'text-destructive'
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
            {liveSpend ? (
              <span
                data-native-chat-live-spend=""
                className="tabular-nums text-2xs text-muted-foreground"
              >
                {compactSpendTriggerText(liveSpend, t)}
              </span>
            ) : null}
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
                {tokens ? `${tokens.used}/${tokens.window} (${percent}%)` : `${percent}%`}
              </span>
            </div>
            <Progress value={filled} aria-label={label} className="mt-2 h-1.5" />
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
            {liveSpend ? <SessionSpendSection spend={liveSpend} /> : null}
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
