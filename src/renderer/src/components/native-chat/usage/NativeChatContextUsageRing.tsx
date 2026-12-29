import { useCallback, useEffect, useRef, useState } from 'react'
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
import { NativeChatAutoCompactWindowControl } from './NativeChatAutoCompactWindowControl'
import type { NativeChatAutoCompactWindow } from './use-structured-agent-session-auto-compact-window'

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

/** Composer ring for context-window usage; hover, click, tap, or Enter shows the provider's breakdown. */
export function NativeChatContextUsageRing({
  usage,
  autoCompactWindow,
  focusComposer
}: {
  usage: NativeChatContextUsageSummary
  autoCompactWindow?: NativeChatAutoCompactWindow
  focusComposer?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { filled, critical, tokens } = contextUsageRingReadout(usage)
  const percent = String(Math.round(usage.percentage * 10) / 10)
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
  const control = useRef<HTMLDivElement>(null)
  /** Focus went into the card, so closing it hands typing back. */
  const tookFocus = useRef(false)
  const openedByKeyboard = useRef(false)
  const focusControl = (): void =>
    control.current?.querySelector<HTMLElement>('[role="slider"]:not([data-disabled])')?.focus()
  const rows = keyContextUsageRows(usage.rows)
  const counted = rows.filter(({ row }) => !row.deferred)
  const deferred = rows.filter(({ row }) => row.deferred)
  return (
    <div
      className="flex"
      // Only mouse hover drives delays; touch leaves before click, and portal entry must cancel pending close.
      onPointerEnter={(event) => {
        if (event.pointerType === 'mouse') {
          if (!tookFocus.current) {
            openedByKeyboard.current = false
          }
          setOpenAfterHover(true)
        }
      }}
      onPointerLeave={(event) => {
        // A pointer passing over must not close the card under someone using the keyboard.
        if (event.pointerType === 'mouse' && !(openedByKeyboard.current && tookFocus.current)) {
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
              'flex size-7 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:size-11',
              critical && 'text-destructive'
            )}
            // A read-only readout: clicking it must not pull focus out of the composer.
            onMouseDown={(event) => event.preventDefault()}
            onClick={(event) => {
              // Open, never toggle: a hover already opened it, and a click must not close it.
              event.preventDefault()
              openedByKeyboard.current = event.detail === 0
              setOpen(true)
              if (openedByKeyboard.current) {
                focusControl()
              }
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
          </button>
        </PopoverTrigger>
        <PopoverContent
          aria-label={label}
          side="top"
          align="end"
          sideOffset={8}
          className={autoCompactWindow ? 'w-80' : 'w-72'}
          collisionPadding={8}
          onOpenAutoFocus={(event) => {
            event.preventDefault()
            if (openedByKeyboard.current) {
              focusControl()
            }
          }}
          onFocus={() => {
            tookFocus.current = true
          }}
          onBlur={(event) => {
            // A window switch blurs to nothing and comes back.
            if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) {
              tookFocus.current = false
            }
          }}
          onPointerDownOutside={() => {
            tookFocus.current = false
          }}
          // Closing on pointer leave or Escape would otherwise focus the ring and strand typing.
          onCloseAutoFocus={(event) => {
            const hadFocus = tookFocus.current
            tookFocus.current = false
            if (hadFocus && openedByKeyboard.current) {
              return
            }
            event.preventDefault()
            if (hadFocus) {
              focusComposer?.()
            }
          }}
        >
          {/* Less the card's own border. */}
          <div className="max-h-[calc(var(--radix-popover-content-available-height)-2px)] overflow-y-auto p-4 scrollbar-sleek">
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
            {usage.estimated ? (
              <p className="mt-3 text-2xs text-muted-foreground">
                {t(
                  'components.native-chat.contextUsage.estimated',
                  'Estimated from the last response.'
                )}
              </p>
            ) : null}
            {autoCompactWindow ? (
              <NativeChatAutoCompactWindowControl
                key={autoCompactWindow.sessionId}
                ref={control}
                control={autoCompactWindow}
                usedTokens={usage.usedTokens}
              />
            ) : null}
          </div>
        </PopoverContent>
      </Popover>
    </div>
  )
}
