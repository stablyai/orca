import { useContext, useId, useLayoutEffect, useRef, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { workerActivityBadgeLabel } from '../../../../../../shared/orchestration/workers/worker-activity-badge'
import { cn } from '@/lib/class-names'
import { observeElementsResize } from '@/lib/dom/shared-resize-observer'
import { useNativeChatDisclosure } from '../disclosure/native-chat-disclosure-store'
import { NativeChatBotFindUnfoldedContext } from '../../viewport/find/native-chat-find-query'
import { NativeChatToolRunWindowContext } from '../../tools/runs/native-chat-tool-run-window-context'
import {
  NativeChatEventDetails,
  NativeChatEventIcon,
  type NativeChatEventBadge
} from '../events/NativeChatEventRow'
import {
  NATIVE_CHAT_TIMELINE_ICON_SLOT_CLASS,
  NATIVE_CHAT_TIMELINE_ROW_CLASS,
  NATIVE_CHAT_TIMELINE_ROW_INTERACTIVE_CLASS,
  NativeChatTimelineRightSlot
} from '../events/native-chat-timeline-row'
import {
  NativeChatMessageTimestamp,
  useNativeChatMessageTimeLabel
} from './NativeChatMessageTimestamp'

/** Takes no width until the row is hovered or holds keyboard focus, so it never cuts the first line
 *  short; kept on touch, where nothing hovers. It stays laid out at zero width, its gap pulled back,
 *  so a row can measure the room it will need. */
const REVEAL =
  'shrink-0 overflow-hidden can-hover:-ml-1.5 can-hover:w-0 can-hover:group-hover/agent-row:ml-0 can-hover:group-hover/agent-row:w-auto can-hover:group-has-[:focus-visible]/agent-row:ml-0 can-hover:group-has-[:focus-visible]/agent-row:w-auto'

/** How much wider an element's text is than its box, to the fraction of a pixel: the text is laid out
 *  whole even where it is drawn cut or the box has no width. Whole-pixel scroll widths miss a line a
 *  fraction of a pixel too long, which already ends in an ellipsis. */
function textOverflow(element: HTMLElement): number {
  const range = document.createRange()
  range.selectNodeContents(element)
  const style = getComputedStyle(element)
  const box =
    element.getBoundingClientRect().width -
    (Number.parseFloat(style.paddingLeft) || 0) -
    (Number.parseFloat(style.paddingRight) || 0)
  return range.getBoundingClientRect().width - box
}

/** The width a part hidden until hover or focus takes once it shows: its content, and the gap it
 *  pulls back with a negative margin meanwhile, which opens only beside a count or the time's slot. */
function hiddenWidth(part: HTMLElement | null): number {
  const cut = part ? textOverflow(part) : 0
  if (!part || cut <= 0.01) {
    return 0
  }
  return part.previousElementSibling || part.nextElementSibling
    ? cut - (Number.parseFloat(getComputedStyle(part).marginLeft) || 0)
    : cut
}

/** Whether the first line is cut now, or would be once the actions show on hover or focus. */
function previewCutShort(
  preview: HTMLElement,
  end: HTMLElement,
  action: HTMLElement | null
): boolean {
  if (preview.scrollHeight > preview.clientHeight + 1) {
    return true
  }
  const overflow = textOverflow(preview)
  if (overflow > 0.01) {
    return true
  }
  const hidden = hiddenWidth(action)
  const line = preview.getBoundingClientRect()
  const endBox = end.getBoundingClientRect()
  // A narrow chat wraps the line under the actions, which then never cut it.
  if (hidden <= 0.01 || line.top >= endBox.bottom - 0.5) {
    return false
  }
  const rowStyle = getComputedStyle(end.parentElement ?? end)
  const gap = Number.parseFloat(rowStyle.columnGap) || 0
  const rtl = rowStyle.direction === 'rtl'
  const room = rtl ? line.left - endBox.right : endBox.left - line.right
  return hidden > -overflow + room - gap + 0.01
}

/**
 * A message between agents as one line: its sender's mark, a kind word for a start or a task, the
 * sender's name, the message's first line and, when there is more to read, a chevron that opens it.
 * The whole line is the button; it names itself in full words ("Task from Parser: …") for screen
 * readers, while the drawn words stay short. A message whose one line shows whole is a plain line.
 */
export function NativeChatAgentMessageRow({
  icon,
  iconStack = false,
  badge,
  kind,
  lead,
  names,
  spokenNames,
  wideNames = false,
  preview,
  countLabel,
  more,
  timestamp,
  spokenState,
  action,
  details,
  clampDetails = true,
  detailsAreRows = false,
  disclosureKey,
  onOpenChange,
  className
}: {
  icon: React.ReactNode
  /** True when `icon` is a multi-icon stack that sizes itself instead of a single 14px mark. */
  iconStack?: boolean
  badge?: NativeChatEventBadge | null
  /** A one-word kind drawn before the name ("Task", "Started"); none for a plain message. */
  kind: string | null
  /** The full lead screen readers hear before the name, e.g. "Message from". */
  lead: string
  /** The drawn sender names; may hold buttons that open a sender. Read by screen readers as `names(spoken)`. */
  names: (spoken: boolean) => React.ReactNode
  spokenNames: string
  /** Lets the sender-name list expand across available row width when no preview follows it. */
  wideNames?: boolean
  /** The message's first line as plain text; empty draws the name and chevron alone. */
  preview: string
  /** Muted count shown beside the trailing controls (e.g. "3 messages"). */
  countLabel?: string
  /** Whether the details hold more than `preview` shows. */
  more: boolean
  timestamp: number | null
  /** Said after the sender's state, never drawn: e.g. "not sent yet". */
  spokenState?: string
  /** Controls shown on hover or keyboard focus, before the time and chevron. */
  action?: React.ReactNode
  /** Null when there is nothing to open. */
  details: React.ReactNode | null
  clampDetails?: boolean
  detailsAreRows?: boolean
  disclosureKey: string
  onOpenChange?: (open: boolean) => void
  className?: string
}): React.JSX.Element {
  const t = useTranslate()
  const disclosure = useNativeChatDisclosure(disclosureKey, false)
  const findWindow = useContext(NativeChatToolRunWindowContext)
  const findActive = useContext(NativeChatBotFindUnfoldedContext) ?? findWindow.findActive
  const time = useNativeChatMessageTimeLabel(timestamp)
  const detailsId = useId()
  const rowRef = useRef<HTMLDivElement | null>(null)
  const previewRef = useRef<HTMLSpanElement | null>(null)
  const endRef = useRef<HTMLSpanElement | null>(null)
  const actionRef = useRef<HTMLSpanElement | null>(null)
  const [previewCut, setPreviewCut] = useState(false)
  const [toggleFocused, setToggleFocused] = useState(false)
  const expandable = details !== null
  const open = disclosure.open
  // A wider update can show the whole message again. Keep its disclosure until focus moves.
  const toggles = expandable && (more || preview === '' || previewCut || open || toggleFocused)
  const shown = toggles && (open || findActive)
  const measures = expandable && !more && preview !== '' && !shown
  useLayoutEffect(() => {
    const node = previewRef.current
    const row = rowRef.current
    const end = endRef.current
    if (!measures || !node || !row || !end) {
      return
    }
    const measure = () => setPreviewCut(previewCutShort(node, end, actionRef.current))
    measure()
    // A narrower chat cuts the line; a wider one can show it whole again.
    const targets: Element[] = [node, end]
    if (row.parentElement) {
      targets.push(row.parentElement)
    }
    const stopObservingResize = observeElementsResize(targets, measure)
    // Hidden actions take no width, so a button coming or going (Edit, Steer ↔ Send) resizes nothing.
    const actions = new MutationObserver(measure)
    if (actionRef.current) {
      actions.observe(actionRef.current, { childList: true, subtree: true, characterData: true })
    }
    return () => {
      stopObservingResize()
      actions.disconnect()
    }
  }, [measures, preview])
  const badgeState =
    badge === 'running'
      ? t('components.native-chat.eventRow.running', 'Running')
      : badge === 'failed'
        ? t('components.native-chat.eventRow.failed', 'Failed')
        : badge === 'working' || badge === 'idle' || badge === 'coordinator'
          ? workerActivityBadgeLabel(badge, t)
          : null
  const state = [badgeState, spokenState].filter(Boolean).join(', ') || null
  const head = [lead, spokenNames].filter(Boolean).join(' ')
  const spokenHead = `${head}${state ? `, ${state}` : ''}`
  const previewShown = preview !== '' && !shown
  // Over the row button, drawn words let clicks through to it; only links and sender buttons take them.
  const content = cn(
    'relative',
    toggles && 'pointer-events-none [&_a]:pointer-events-auto [&_button]:pointer-events-auto'
  )
  // Fold members also expose a text-relative container for their compact rows.
  return (
    <div
      className={cn(
        '@container/agent-row [[data-native-chat-bot-fold-member]_&]:text-sm [[data-native-chat-bot-fold-member]_&]:[container-name:agent-row_bot-update]',
        className
      )}
    >
      <div
        ref={rowRef}
        className={cn(
          NATIVE_CHAT_TIMELINE_ROW_CLASS,
          'group/agent-row @max-[14em]/bot-update:grid @max-[14em]/bot-update:grid-cols-[auto_minmax(0,1fr)_auto] @max-[14em]/bot-update:gap-x-1 @max-[14em]/bot-update:gap-y-0',
          toggles && NATIVE_CHAT_TIMELINE_ROW_INTERACTIVE_CLASS,
          '@max-[400px]/agent-row:has-[[data-agent-start-items]]:items-start',
          previewShown &&
            '@max-[400px]/agent-row:flex-wrap @max-[400px]/agent-row:gap-y-0 @max-[400px]/agent-row:pb-1'
        )}
      >
        {toggles ? (
          <button
            type="button"
            aria-expanded={shown}
            aria-controls={shown ? detailsId : undefined}
            onFocus={(event) => {
              if (event.currentTarget.closest('[data-native-chat-bot-fold-member]')) {
                setToggleFocused(true)
              }
            }}
            onBlur={() => setToggleFocused(false)}
            className="absolute inset-0 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring @max-[14em]/bot-update:focus-visible:ring-inset"
            onClick={() => {
              disclosure.setOpen(!open)
              onOpenChange?.(!open)
            }}
          >
            <span className="sr-only">
              {`${spokenHead}${preview ? `: ${preview}` : ''}${countLabel ? `, ${countLabel}` : ''}${time ? `, ${time}` : ''}`}
            </span>
          </button>
        ) : null}
        <span
          className={cn(
            content,
            iconStack ? 'flex min-h-lh shrink-0 items-center' : NATIVE_CHAT_TIMELINE_ICON_SLOT_CLASS
          )}
          aria-hidden={toggles || undefined}
        >
          {iconStack ? icon : <NativeChatEventIcon badge={badge}>{icon}</NativeChatEventIcon>}
        </span>
        {toggles ? null : <span className="sr-only">{`${lead} `}</span>}
        <span
          className={cn(
            content,
            'flex min-w-0 shrink items-center gap-1.5 whitespace-nowrap @max-[14em]/bot-update:contents',
            // A narrow row moves item chips that can't fit beside the name under it, to the kind
            // word's edge, which is the first line's edge too: the names join this box to wrap in it.
            '@max-[400px]/agent-row:max-w-fit @max-[400px]/agent-row:grow @max-[400px]/agent-row:basis-0 @max-[400px]/agent-row:gap-1 @max-[400px]/agent-row:overflow-clip @max-[400px]/agent-row:[overflow-clip-margin:6px] @max-[400px]/agent-row:has-[[data-agent-start-items]]:flex-wrap'
          )}
        >
          {kind ? (
            <span
              aria-hidden
              className="shrink-0 @max-[400px]/agent-row:me-0.5 @max-[14em]/bot-update:text-xs @max-[14em]/bot-update:whitespace-normal @max-[14em]/bot-update:[overflow-wrap:anywhere]"
            >
              {kind}
            </span>
          ) : null}
          <span
            className={cn(
              // The preview yields to the names. Leave room at the clip edge for sender padding and its focus ring.
              'flex min-w-0 shrink items-center overflow-clip gap-1 font-medium text-chat-sender [overflow-clip-margin:6px]',
              wideNames ? 'max-w-full' : 'max-w-[max(100cqw-13rem,14rem)]',
              '@max-[400px]/agent-row:contents @max-[14em]/bot-update:[&>.truncate]:min-w-0 @max-[14em]/bot-update:[&_button]:relative @max-[400px]/bot-update:pointer-coarse:[&>button]:min-h-7',
              kind
                ? '@max-[14em]/bot-update:[&>.truncate]:col-span-full'
                : '@max-[14em]/bot-update:[&>.truncate]:col-start-2'
            )}
          >
            {names(!toggles)}
          </span>
        </span>
        {toggles ? null : (
          <span className="sr-only">{`${state ? `, ${state}` : ''}${preview ? ': ' : ''}`}</span>
        )}
        {previewShown ? (
          <span
            ref={previewRef}
            aria-hidden={toggles || undefined}
            className={cn(
              content,
              'min-w-0 grow basis-0 truncate',
              '@max-[400px]/agent-row:order-last @max-[400px]/agent-row:max-w-none @max-[400px]/agent-row:basis-full @max-[400px]/agent-row:ps-6',
              '@max-[14em]/bot-update:col-span-full @max-[14em]/bot-update:line-clamp-2 @max-[14em]/bot-update:ps-0! @max-[14em]/bot-update:leading-snug @max-[14em]/bot-update:whitespace-normal @max-[14em]/bot-update:[overflow-wrap:anywhere] @max-[6em]/bot-update:line-clamp-3'
            )}
          >
            {preview}
          </span>
        ) : null}
        {!toggles && time ? <span className="sr-only">{`, ${time}`}</span> : null}
        {/* Pinned to the row's end: count, hover actions, and the aligned right-column chevron. */}
        <span
          ref={endRef}
          className="ms-auto flex min-h-lh shrink-0 items-center gap-1.5 empty:hidden @max-[14em]/bot-update:contents"
        >
          {countLabel ? (
            <span
              aria-hidden={toggles || undefined}
              className={cn(
                content,
                'shrink-0 text-xs tabular-nums whitespace-nowrap text-chat-foreground-faint @max-[14em]/bot-update:col-span-full @max-[14em]/bot-update:whitespace-normal'
              )}
            >
              {countLabel}
            </span>
          ) : null}
          {action ? (
            // Width-revealed rather than faded, so the hidden buttons never cover the row's own button.
            <span ref={actionRef} className={cn(content, REVEAL, 'flex items-center')}>
              {action}
            </span>
          ) : null}
          {expandable ? (
            <NativeChatTimelineRightSlot
              kind="chevron"
              open={shown}
              revealOnHover
              className={cn(
                'ms-0 @max-[14em]/bot-update:col-start-3 @max-[14em]/bot-update:row-start-1 @max-[14em]/bot-update:can-hover:opacity-100',
                !toggles && 'invisible @max-[14em]/bot-update:hidden'
              )}
            />
          ) : null}
        </span>
      </div>
      {shown ? (
        <NativeChatEventDetails
          id={detailsId}
          clamp={clampDetails}
          findActive={findActive}
          rows={detailsAreRows}
        >
          {timestamp !== null ? (
            <NativeChatMessageTimestamp
              timestamp={timestamp}
              className="@max-[14em]/bot-update:whitespace-normal"
            />
          ) : null}
          {details}
        </NativeChatEventDetails>
      ) : null}
    </div>
  )
}
