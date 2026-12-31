import { Children, useContext, useId, useLayoutEffect, useRef, useState, type Ref } from 'react'
import { Check, X } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { isSidebarLabelTruncated } from '@/components/ui/truncated-sidebar-label'
import { observeElementsResize } from '@/lib/dom/shared-resize-observer'
import { AgentWorkingSpinner } from '@/components/agent/status/AgentWorkingSpinner'
import { AgentQuestionIcon } from '@/components/agent/status/AgentQuestionIcon'
import type { WorkerActivityBadge } from '#shared/orchestration/workers/worker-activity-badge'
import {
  NativeChatMessageTimestamp,
  useNativeChatMessageTimeLabel
} from '../rows/NativeChatMessageTimestamp'
import { useNativeChatDisclosure } from '../disclosure/native-chat-disclosure-store'
import { NativeChatExpandable } from '../disclosure/NativeChatExpandable'
import { NativeChatToolRunWindowContext } from '../../tools/runs/native-chat-tool-run-window-context'
import {
  NATIVE_CHAT_TIMELINE_ICON_SLOT_CLASS,
  NATIVE_CHAT_TIMELINE_ROW_CLASS,
  NATIVE_CHAT_TIMELINE_ROW_INTERACTIVE_CLASS,
  NativeChatTimelineRightSlot
} from './native-chat-timeline-row'

/** Hidden until the row is hovered or holds keyboard focus; kept on touch, where nothing hovers.
 *  Same reveal as a message's time and copy, so nothing shifts when it shows. */
const REVEAL_OPACITY =
  'transition-opacity can-hover:opacity-0 group-hover/event-row:opacity-100 group-has-[:focus-visible]/event-row:opacity-100'
const REVEAL_POINTER =
  'can-hover:pointer-events-none group-hover/event-row:pointer-events-auto group-has-[:focus-visible]/event-row:pointer-events-auto'
const NATIVE_CHAT_EVENT_ROW_REVEAL = `${REVEAL_OPACITY} ${REVEAL_POINTER}`

export type NativeChatEventBadge =
  | WorkerActivityBadge
  | 'running'
  | 'failed'
  | 'passed'
  | 'needs-input'
  | 'queued'
  | 'done'

/** The row's 14px mark with its state in a badge at the bottom right: a spinner while it runs, a red ✕ when it failed, a green ✓ when it passed. */
export function NativeChatEventIcon({
  children,
  badge,
  badgeClassName,
  staticWorkingBadge = false
}: {
  children: React.ReactNode
  badge?: NativeChatEventBadge | null
  badgeClassName?: string
  staticWorkingBadge?: boolean
}): React.JSX.Element {
  return (
    <span className="relative flex size-3.5 items-center justify-center">
      {children}
      {badge ? (
        <span
          aria-hidden
          data-event-badge={badge}
          className={cn(
            'absolute -right-1 -bottom-1 flex size-2.5 items-center justify-center rounded-full bg-chat-pane',
            badgeClassName
          )}
        >
          {badge === 'running' || badge === 'working' ? (
            staticWorkingBadge ? (
              <span className="size-1.5 rounded-full bg-agent-working-text" />
            ) : (
              <AgentWorkingSpinner size={7} />
            )
          ) : badge === 'failed' ? (
            <span className="flex size-2 items-center justify-center rounded-full bg-destructive text-chat-pane">
              <X className="size-1.5" strokeWidth={4} aria-hidden />
            </span>
          ) : badge === 'passed' ? (
            <span className="flex size-2 items-center justify-center rounded-full bg-status-success text-chat-pane">
              <Check className="size-1.5" strokeWidth={4} aria-hidden />
            </span>
          ) : badge === 'needs-input' ? (
            <AgentQuestionIcon className="size-2" />
          ) : badge === 'coordinator' ? (
            <AgentQuestionIcon className="size-2 text-muted-foreground" />
          ) : badge === 'queued' || badge === 'idle' ? (
            <span className="size-2 rounded-full border-[1.5px] border-muted-foreground" />
          ) : (
            <span className="size-2 rounded-full bg-status-success" />
          )}
        </span>
      ) : null}
    </span>
  )
}

/** Details cut at about four lines, with Show more, in the quiet fill comments use. */
export function NativeChatEventDetails({
  id,
  clamp,
  findActive,
  rows,
  flush = false,
  fullKey,
  tail,
  footer,
  preview,
  children
}: {
  id: string
  clamp: boolean
  /** Find reads drawn text, so a search shows the details whole. */
  findActive: boolean
  /** Details that are rows themselves: indented without the fill, whose color would show behind their controls. */
  rows: boolean
  /** Lines up with the row's words, for a row that has no icon. */
  flush?: boolean
  /** Where the transcript remembers Show more; without one it lasts as long as the row is mounted. */
  fullKey?: string
  /** Ends the details once they show whole, and never counts toward the cut. */
  tail?: React.ReactNode
  /** Under the details, never cut with them. */
  footer?: React.ReactNode
  /** The start of long details, drawn in their place while cut. */
  preview?: React.ReactNode
  children: React.ReactNode
}) {
  const t = useTranslate()
  const body = useRef<HTMLDivElement | null>(null)
  const [overflows, setOverflows] = useState(false)
  const previewed = preview !== undefined
  const { open: chosenFull, setOpen: setFull } = useNativeChatDisclosure(fullKey, !clamp)
  const full = chosenFull || findActive
  useLayoutEffect(() => {
    const node = body.current
    if (!node || full || rows) {
      return
    }
    const measure = () => setOverflows(node.scrollHeight > node.clientHeight + 1)
    measure()
    // A narrower transcript or an image that loads later can push the words past the cut.
    return observeElementsResize([node, ...Array.from(node.children)], measure)
  }, [children, preview, full, rows])
  if (rows) {
    return (
      <div id={id} className={cn('mt-1', !flush && 'ml-5')}>
        {children}
      </div>
    )
  }
  return (
    <div
      id={id}
      className={cn(
        'mt-0.5 mb-1 rounded-[10px] bg-foreground/[0.035] px-2 pt-1.5 pb-2 dark:bg-foreground/[0.045]',
        !flush && 'ml-5'
      )}
    >
      <div
        ref={body}
        className={cn(
          // Reaches into the card's side padding, so a wrapped code name's fill is not clipped.
          '-mx-2 flex flex-col gap-1.5 px-2 text-sm leading-5 text-chat-foreground [overflow-wrap:anywhere]',
          !full && 'max-h-[86px] overflow-hidden',
          !full &&
            overflows &&
            '[mask-image:linear-gradient(to_bottom,#000_calc(100%-44px),transparent)]'
        )}
      >
        {previewed && !full ? preview : children}
      </div>
      {full || !(previewed || overflows) ? tail : null}
      {clamp && !findActive && (previewed || overflows || full) ? (
        <button
          type="button"
          data-native-chat-message-fold=""
          aria-expanded={full}
          className="mt-1.5 rounded-sm text-xs font-medium text-chat-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => setFull(!full)}
        >
          {full
            ? t('components.native-chat.eventRow.showLess', 'Show less')
            : t('components.native-chat.eventRow.showMore', 'Show more')}
        </button>
      ) : null}
      {footer}
    </div>
  )
}

/** The row's words as pieces of its one line: a bare text run becomes its own piece, which cuts
 *  short with an ellipsis and shows whole on hover (a flex row can't shrink bare text). */
function rowParts(children: React.ReactNode): React.ReactNode[] {
  const seen = new Map<string, number>()
  return Children.toArray(children).flatMap((child): React.ReactNode[] => {
    if (typeof child !== 'string' && typeof child !== 'number') {
      return [child]
    }
    const text = String(child).trim()
    if (!text) {
      return []
    }
    // Keyed by its words, so a row whose parts change keeps each text piece its own.
    const repeat = seen.get(text) ?? 0
    seen.set(text, repeat + 1)
    return [
      <span key={`text:${text}:${repeat}`} className="min-w-0 truncate" title={text}>
        {text}
      </span>
    ]
  })
}

/**
 * One status line in the transcript: icon · text, then on hover or keyboard focus its action, a chevron
 * and the time. With details the whole row is the button that opens them; links, chips and the action
 * sit above that button, never inside it. Its open state lives in the transcript's disclosure store
 * under `disclosureKey`, so scrolling it out of the window and back keeps it.
 */
export function NativeChatEventRow({
  icon,
  badge,
  children,
  label,
  cutTitle,
  action,
  timestamp,
  details,
  detailsPreview,
  detailsFullKey,
  detailsTail,
  detailsOpenByDefault,
  detailsFooter,
  disclosureKey,
  defaultOpen = false,
  open: openProp,
  onOpenChange,
  buttonRef,
  clampDetails = true,
  detailsAreRows = false,
  chevronInline = false,
  chevronAtRest = false,
  staticWorkingBadge = false,
  onOpen,
  hoverFill = true,
  className
}: {
  /** Left out, the words and details start at the text's own edge. */
  icon?: React.ReactNode
  /** Its state on the mark; screen readers hear it with the row's words. */
  badge?: NativeChatEventBadge | null
  /** Render a static amber dot instead of a spinner for running/working badges. */
  staticWorkingBadge?: boolean
  /** The row's words; may hold links and chips. */
  children: React.ReactNode
  /** The words as plain text: the row button's name, with the time. */
  label?: string
  /** Hover title in place of `label`, shown only while a word is cut short. */
  cutTitle?: string
  /** Shown right after the words on hover or focus, e.g. an open button. */
  action?: React.ReactNode
  timestamp?: number | null
  details?: React.ReactNode
  /** The start of long details, so a cut row need not draw all of them. */
  detailsPreview?: React.ReactNode
  detailsFullKey?: string
  detailsTail?: React.ReactNode
  /** A saved choice that opens these details; a change of it opens or closes them at once. */
  detailsOpenByDefault?: boolean
  detailsFooter?: React.ReactNode
  /** Where the transcript remembers whether this row's details are open. */
  disclosureKey?: string
  defaultOpen?: boolean
  /** Given by a row that keeps its open state itself; it changes through `onOpenChange`. */
  open?: boolean
  onOpenChange?: (open: boolean) => void
  buttonRef?: Ref<HTMLButtonElement>
  /** Reports cut at about four lines; a short list of links shows whole. */
  clampDetails?: boolean
  detailsAreRows?: boolean
  /** The chevron follows the words, as a summary row's only control. */
  chevronInline?: boolean
  /** Keeps the inline chevron in view without hover, for a row whose live work invites opening. */
  chevronAtRest?: boolean
  /** Makes the full row a navigation button with an aligned trailing ↗ when there are no details. */
  onOpen?: () => void
  /** False keeps a clickable row from filling on hover; focus ring and click stay. */
  hoverFill?: boolean
  className?: string
}): React.JSX.Element {
  const disclosure = useNativeChatDisclosure(disclosureKey, defaultOpen)
  const { findActive } = useContext(NativeChatToolRunWindowContext)
  const t = useTranslate()
  const toggles = details !== undefined && details !== null && details !== false
  const clickable = toggles || onOpen !== undefined
  const time = useNativeChatMessageTimeLabel(clickable ? timestamp : null)
  const state =
    badge === 'running'
      ? t('components.native-chat.eventRow.running', 'Running')
      : badge === 'failed'
        ? t('components.native-chat.eventRow.failed', 'Failed')
        : null
  const detailsId = useId()
  const words = useRef<HTMLSpanElement | null>(null)
  const open = openProp ?? disclosure.open
  const hasTime = timestamp !== undefined && timestamp !== null
  // Find searches drawn text: while it has a query, folded details are drawn so it can reach them.
  const shown = open || findActive
  const hasRightSlot = (toggles && !chevronInline) || (!toggles && onOpen !== undefined)
  const hasAction = action !== undefined && action !== null && action !== false
  const hasOverlay = hasAction || hasTime
  const inlineHoverTime = (hasRightSlot || chevronInline) && !hasAction && hasTime
  return (
    <div className={className}>
      <div
        className={cn(
          NATIVE_CHAT_TIMELINE_ROW_CLASS,
          'group/event-row @container/event-row',
          clickable && hoverFill && NATIVE_CHAT_TIMELINE_ROW_INTERACTIVE_CLASS
        )}
      >
        {clickable ? (
          <button
            type="button"
            ref={buttonRef}
            aria-expanded={toggles ? shown : undefined}
            aria-controls={toggles && shown ? detailsId : undefined}
            aria-label={[label, state, time].filter(Boolean).join(', ') || undefined}
            // The words take no pointer, so a name cut short shows whole here.
            title={cutTitle === undefined ? label : undefined}
            onPointerEnter={
              cutTitle === undefined
                ? undefined
                : (event) => {
                    const cut = Array.from(words.current?.children ?? []).some((word) =>
                      isSidebarLabelTruncated(word)
                    )
                    event.currentTarget.title = cut ? cutTitle : ''
                  }
            }
            className="absolute inset-0 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => {
              if (toggles) {
                if (openProp === undefined) {
                  disclosure.setOpen(!open)
                }
                onOpenChange?.(!open)
              } else {
                onOpen?.()
              }
            }}
          />
        ) : null}
        {icon === undefined ? null : (
          <span
            className={cn(
              NATIVE_CHAT_TIMELINE_ICON_SLOT_CLASS,
              'relative',
              clickable &&
                'pointer-events-none [&_a]:pointer-events-auto [&_button]:pointer-events-auto'
            )}
          >
            <NativeChatEventIcon badge={badge} staticWorkingBadge={staticWorkingBadge}>
              {icon}
            </NativeChatEventIcon>
          </span>
        )}
        {/* Always one line: its parts sit side by side and the ones that can shrink (chips, names)
            cut short with an ellipsis; clipping only sideways keeps chip focus rings whole. */}
        <span
          ref={words}
          className={cn(
            'relative flex min-w-0 items-center gap-x-1 overflow-x-clip whitespace-nowrap [&>*]:min-w-0 [&>*]:overflow-x-clip [&>*]:text-ellipsis',
            !(toggles && chevronInline) && 'grow basis-0',
            clickable &&
              'pointer-events-none [&_a]:pointer-events-auto [&_button]:pointer-events-auto'
          )}
        >
          {/* A row with no button says its state in its own text. */}
          {state && !clickable ? <span className="sr-only">{state}, </span> : null}
          {rowParts(children)}
        </span>
        {toggles && chevronInline ? (
          <NativeChatTimelineRightSlot
            kind="chevron"
            open={shown}
            revealOnHover={!chevronAtRest}
            className="ms-0 -ml-0.5 size-3.5"
          />
        ) : null}
        {/* Hover-only action and timestamp overlay: takes 0px at rest and never shifts row text or the right slot. */}
        {hasOverlay ? (
          <span
            className={cn(
              'relative ml-auto flex shrink-0 items-center gap-1.5 pl-2 can-hover:absolute can-hover:inset-y-0 can-hover:bg-chat-pane can-hover:before:pointer-events-none can-hover:before:absolute can-hover:before:inset-y-0 can-hover:before:right-full can-hover:before:w-4 can-hover:before:bg-linear-to-r can-hover:before:from-transparent can-hover:before:to-chat-pane can-hover:before:content-[""]',
              hasRightSlot ? 'can-hover:right-7' : 'can-hover:right-1.5',
              inlineHoverTime
                ? cn(
                    'pointer-events-none',
                    (chevronInline || !shown) &&
                      `transition-opacity can-hover:opacity-0 group-hover/event-row:opacity-100 ${chevronInline ? 'group-has-[:focus-visible]/event-row:opacity-100' : 'group-focus-within/event-row:opacity-100'}`
                  )
                : clickable
                  ? cn('pointer-events-none', !shown && REVEAL_OPACITY)
                  : !shown && NATIVE_CHAT_EVENT_ROW_REVEAL
            )}
          >
            {action ? (
              <span
                className={cn(
                  'relative flex',
                  clickable && 'pointer-events-auto',
                  clickable && !shown && REVEAL_POINTER
                )}
              >
                {action}
              </span>
            ) : null}
            {hasTime ? (
              // A narrow pane drops the time; the row button still names it.
              <span className="hidden @sm/event-row:block">
                <NativeChatMessageTimestamp timestamp={timestamp} />
              </span>
            ) : null}
          </span>
        ) : null}
        {hasRightSlot ? (
          <NativeChatTimelineRightSlot
            kind={toggles ? 'chevron' : 'open'}
            open={shown}
            revealOnHover
            className="ms-0"
          />
        ) : null}
      </div>
      {toggles ? (
        <NativeChatExpandable open={shown} openByDefault={detailsOpenByDefault}>
          <NativeChatEventDetails
            id={detailsId}
            clamp={clampDetails}
            findActive={findActive}
            rows={detailsAreRows}
            flush={icon === undefined}
            fullKey={detailsFullKey}
            tail={detailsTail}
            footer={detailsFooter}
            preview={detailsPreview}
          >
            {details}
          </NativeChatEventDetails>
        </NativeChatExpandable>
      ) : null}
    </div>
  )
}
