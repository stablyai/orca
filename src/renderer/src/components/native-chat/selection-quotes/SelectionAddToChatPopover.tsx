import {
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject
} from 'react'
import { Quote } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { addViewportSizeChangeListener } from '@/lib/window-activity/viewport-size-change-listener'
import { useTranslate } from '@/i18n/use-translate'
import { isSelectionChangeFromCopyClamp } from '../../../../../shared/native-chat/input/quotes/native-chat-quote-selection'
import { isSameSelection, readSelectionEnds } from './selection-ends'
import {
  SELECTION_POPOVER_PADDING,
  selectionPopoverAnchor,
  type SelectionPopoverAnchor
} from './selection-popover-anchor'

// Why: shown at once, a double-click's action would sit under the pointer and take the third click.
const DOUBLE_CLICK_SETTLE_MS = 500

type QuoteRequest = {
  text: string
  anchor: SelectionPopoverAnchor
}

export type QuotableSelection = { text: string; range: Range }

export type SelectionPopoverAction = {
  label: string
  icon: ReactNode
  disabledReason?: string | null
  onClick: (text: string, button: DOMRect) => void
}

/** Offers "Add to chat" beside a settled selection inside `rootRef` that `readQuotable` accepts. */
export function SelectionAddToChatPopover({
  rootRef,
  enabled,
  readQuotable,
  onSelectionSettled,
  onAdd,
  secondaryAction
}: {
  rootRef: RefObject<HTMLElement | null>
  enabled: boolean
  readQuotable: (root: HTMLElement) => QuotableSelection | null
  /** Runs once per changed selection, before the offer is read. */
  onSelectionSettled?: (root: HTMLElement) => void
  /** `button` is where the offer was clicked, for a surface that opens a menu from it. */
  onAdd: (text: string, button: DOMRect) => void
  /** Optional second action placed beside "Add to Chat" when the surface supports it. */
  secondaryAction?: SelectionPopoverAction
}): React.JSX.Element {
  const t = useTranslate()
  const [request, setRequest] = useState<QuoteRequest | null>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const virtualRef = useMemo(() => ({ current: request?.anchor ?? null }), [request])
  // Why: inline callbacks must not re-install the document listeners every render.
  const readLatestQuotable = useEffectEvent(readQuotable)
  const settleSelection = useEffectEvent((root: HTMLElement) => onSelectionSettled?.(root))

  useEffect(() => {
    const root = rootRef.current
    if (!enabled || !root) {
      return
    }
    // The selection last offered or left alone; an offer runs only once the selection has moved since.
    let baseline = readSelectionEnds()
    // Re-dragging the baseline range moves the selection away and back, which a compare alone misses.
    let movedSinceBaseline = false
    const resetBaseline = (ends = readSelectionEnds()): void => {
      baseline = ends
      movedSinceBaseline = false
    }
    let timer: number | undefined
    // The offered text, mirrored here so a selection change can compare it outside a state updater.
    let offered: string | null = null
    const show = (next: QuoteRequest | null): void => {
      offered = next?.text ?? null
      setRequest(next)
    }
    const close = (): void => {
      window.clearTimeout(timer)
      show(null)
    }
    const onPointerDown = (event: PointerEvent): void => {
      if (event.target instanceof Node && contentRef.current?.contains(event.target)) {
        return
      }
      close()
      resetBaseline()
    }
    // `point` is where the pointer was released; a keyboard selection is offered at its end.
    const offer = (point: { x: number; y: number } | null, delay = 0): void => {
      // A press or key that left the selection as it was (a scrollbar, a timestamp) selected nothing.
      const live = readSelectionEnds()
      if (!movedSinceBaseline && isSameSelection(baseline, live)) {
        return
      }
      resetBaseline(live)
      settleSelection(root)
      window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        const quotable = readLatestQuotable(root)
        if (!quotable) {
          show(null)
          return
        }
        show({ text: quotable.text, anchor: selectionPopoverAnchor(quotable.range, point) })
      }, delay)
    }
    const onMouseUp = (event: MouseEvent): void => {
      if (event.button === 0) {
        offer(
          { x: event.clientX, y: event.clientY },
          event.detail === 2 ? DOUBLE_CLICK_SETTLE_MS : 0
        )
      }
    }
    const onKeyUp = (): void => offer(null)
    const onSelectionChange = (event: Event): void => {
      if (isSelectionChangeFromCopyClamp(document, event)) {
        resetBaseline()
        return
      }
      if (!movedSinceBaseline && !isSameSelection(baseline, readSelectionEnds())) {
        movedSinceBaseline = true
      }
      if (offered !== null && readLatestQuotable(root)?.text !== offered) {
        show(null)
      }
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('selectionchange', onSelectionChange)
    window.addEventListener('mouseup', onMouseUp)
    document.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', close)
    const removeResizeListener = addViewportSizeChangeListener(close)
    return () => {
      close()
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('selectionchange', onSelectionChange)
      window.removeEventListener('mouseup', onMouseUp)
      document.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', close)
      removeResizeListener()
    }
  }, [enabled, rootRef])

  return (
    <Popover open={request !== null} onOpenChange={(open) => !open && setRequest(null)}>
      <PopoverAnchor virtualRef={virtualRef} />
      {request ? (
        <PopoverContent
          ref={contentRef}
          align="start"
          side="top"
          sideOffset={6}
          collisionPadding={SELECTION_POPOVER_PADDING}
          hideWhenDetached
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
          // Keeps the selection, and the focus, where they are until the quote is taken.
          onMouseDown={(event) => event.preventDefault()}
          // Never takes focus itself, so it must not keep the composer from taking it.
          data-focus-behavior="page"
        >
          <div className="flex items-center gap-0.5 p-0.5">
            <Button
              variant="ghost"
              size="xs"
              onClick={(event) => {
                // Taken or not (the composer may have locked since), the offer is spent.
                setRequest(null)
                onAdd(request.text, event.currentTarget.getBoundingClientRect())
              }}
            >
              <Quote />
              {t('components.native-chat.addSelectionToChat', 'Add to Chat')}
            </Button>
            {secondaryAction ? (
              <>
                <div aria-hidden="true" className="mx-0.5 h-3.5 w-px bg-border" />
                <SelectionSecondaryButton
                  action={secondaryAction}
                  onInvoke={(button) => {
                    setRequest(null)
                    secondaryAction.onClick(request.text, button)
                  }}
                />
              </>
            ) : null}
          </div>
        </PopoverContent>
      ) : null}
    </Popover>
  )
}

function SelectionSecondaryButton({
  action,
  onInvoke
}: {
  action: SelectionPopoverAction
  onInvoke: (button: DOMRect) => void
}): React.JSX.Element {
  const disabledReason = action.disabledReason ?? null
  const button = (
    <Button
      variant="ghost"
      size="xs"
      // Why aria-disabled: a natively disabled button drops hover events and cannot show its tooltip.
      aria-disabled={disabledReason !== null || undefined}
      aria-description={disabledReason ?? undefined}
      onClick={(event) => {
        if (disabledReason === null) {
          onInvoke(event.currentTarget.getBoundingClientRect())
        }
      }}
    >
      {action.icon}
      {action.label}
    </Button>
  )
  if (disabledReason === null) {
    return button
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent side="top" sideOffset={6}>
        {disabledReason}
      </TooltipContent>
    </Tooltip>
  )
}
