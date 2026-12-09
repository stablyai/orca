import { useEffect, useEffectEvent, useMemo, useRef, useState, type RefObject } from 'react'
import { Quote } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { addViewportSizeChangeListener } from '@/lib/window-activity/viewport-size-change-listener'
import { useTranslate } from '@/i18n/use-translate'
import {
  isSelectionChangeFromCopyClamp,
  shadowTreeSelection
} from '../../../../../shared/native-chat/input/quotes/native-chat-quote-selection'

// Why: shown at once, a double-click's action would sit under the pointer and take the third click.
const DOUBLE_CLICK_SETTLE_MS = 500

type QuoteRequest = {
  text: string
  anchor: { getBoundingClientRect: () => DOMRect; contextElement?: Element }
}

type RangeEndpoints = {
  startContainer: Node
  startOffset: number
  endContainer: Node
  endOffset: number
}

export type QuotableSelection = { text: string; rawText?: string; range: Range }

function readSelectionEndpoints(selection: Selection | null): RangeEndpoints | null {
  if (!selection || selection.rangeCount !== 1) {
    return null
  }
  if (selection.isCollapsed) {
    const shadow = shadowTreeSelection(selection)
    if (!shadow) {
      return null
    }
    return {
      startContainer: shadow.range.startContainer,
      startOffset: shadow.range.startOffset,
      endContainer: shadow.range.endContainer,
      endOffset: shadow.range.endOffset
    }
  }
  const range = selection.getRangeAt(0)
  return {
    startContainer: range.startContainer,
    startOffset: range.startOffset,
    endContainer: range.endContainer,
    endOffset: range.endOffset
  }
}

function endpointsEqual(a: RangeEndpoints, b: RangeEndpoints): boolean {
  return (
    a.startContainer === b.startContainer &&
    a.startOffset === b.startOffset &&
    a.endContainer === b.endContainer &&
    a.endOffset === b.endOffset
  )
}

// Why: ignores selection changes in split/unrelated panes without invoking full quotable extraction.
function selectionTouchesRoot(root: HTMLElement, selection: Selection | null): boolean {
  if (!selection || selection.rangeCount === 0) {
    return false
  }
  if (!selection.isCollapsed) {
    const range = selection.getRangeAt(0)
    return (
      root.contains(range.startContainer) ||
      root.contains(range.endContainer) ||
      (typeof range.intersectsNode === 'function' && range.intersectsNode(root))
    )
  }
  const anchor = selection.anchorNode
  if (anchor !== null && root.contains(anchor)) {
    const host =
      anchor instanceof Element && anchor.shadowRoot
        ? anchor
        : anchor.childNodes[selection.anchorOffset]
    if (host instanceof Element && host.shadowRoot) {
      return true
    }
  }
  const active = document.activeElement
  return active instanceof Element && active.shadowRoot !== null && root.contains(active)
}

/** Offers "Add to chat" beside a settled selection inside `rootRef` that `readQuotable` accepts. */
export function SelectionAddToChatPopover({
  rootRef,
  enabled,
  suspended = false,
  readQuotable,
  onSelectionSettled,
  onAdd
}: {
  rootRef: RefObject<HTMLElement | null>
  enabled: boolean
  /** Temporarily suppresses offers without tearing down document/window listeners. */
  suspended?: boolean
  readQuotable: (root: HTMLElement) => QuotableSelection | null
  /** Runs once per changed selection; receives the already-read quotable selection when available. */
  onSelectionSettled?: (root: HTMLElement, quotable: QuotableSelection | null) => void
  /** `button` is where the offer was clicked, for a surface that opens a menu from it. */
  onAdd: (text: string, button: DOMRect) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [request, setRequest] = useState<QuoteRequest | null>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const offeredEndpointsRef = useRef<RangeEndpoints | null>(null)
  const suspendedRef = useRef(suspended)
  const closeRef = useRef<(() => void) | null>(null)
  const virtualRef = useMemo(() => ({ current: request?.anchor ?? null }), [request])
  // Why: inline callbacks must not re-install the document listeners every render.
  const readLatestQuotable = useEffectEvent(readQuotable)
  const settleSelection = useEffectEvent((root: HTMLElement, quotable: QuotableSelection | null) =>
    onSelectionSettled?.(root, quotable)
  )

  const dismiss = (): void => {
    offeredEndpointsRef.current = null
    setRequest(null)
  }

  useEffect(() => {
    suspendedRef.current = suspended
    if (suspended) {
      closeRef.current?.()
    }
  }, [suspended])

  useEffect(() => {
    const root = rootRef.current
    if (!enabled || !root) {
      return
    }
    let selectionChanged = false
    let timer: number | undefined
    const show = (next: QuoteRequest | null, range?: Range): void => {
      offeredEndpointsRef.current =
        next && range
          ? {
              startContainer: range.startContainer,
              startOffset: range.startOffset,
              endContainer: range.endContainer,
              endOffset: range.endOffset
            }
          : null
      setRequest(next)
    }
    const close = (): void => {
      window.clearTimeout(timer)
      show(null)
    }
    closeRef.current = close
    const presentOffer = (
      point: { x: number; y: number } | null,
      quotable: QuotableSelection | null
    ): void => {
      if (!quotable) {
        show(null)
        return
      }
      const { text, range } = quotable
      const held = range.getBoundingClientRect()
      let anchorX: number
      let anchorY: number
      if (point !== null) {
        anchorX = point.x
        anchorY = point.y
      } else {
        // Why: keyboard selection has no pointer coordinate; avoid getClientRects on mouse release.
        const rects = range.getClientRects()
        const end = rects.item(rects.length - 1) ?? held
        anchorX = end.right
        anchorY = end.top
      }
      const dx = anchorX - held.left
      const dy = anchorY - held.top
      show(
        {
          text,
          anchor: {
            getBoundingClientRect: () => {
              const now = range.getBoundingClientRect()
              return new DOMRect(now.left + dx, now.top + dy)
            },
            // Why: lets the popover follow the text's scroller, and hide once it is clipped.
            contextElement: range.startContainer.parentElement ?? undefined
          }
        },
        range
      )
    }
    const onPointerDown = (event: PointerEvent): void => {
      if (event.target instanceof Node && contentRef.current?.contains(event.target)) {
        return
      }
      close()
      selectionChanged = false
    }
    // `point` is where the pointer was released; a keyboard selection is offered at its end.
    const offer = (point: { x: number; y: number } | null, delay = 0): void => {
      // A press or key that left the selection as it was (a scrollbar, a timestamp) selected nothing.
      if (!selectionChanged || suspendedRef.current) {
        return
      }
      selectionChanged = false
      window.clearTimeout(timer)
      if (delay > 0) {
        // Copy-on-select still runs immediately even when the popover waits out a potential triple-click.
        settleSelection(root, null)
        timer = window.setTimeout(() => {
          if (suspendedRef.current) {
            return
          }
          presentOffer(point, readLatestQuotable(root))
        }, delay)
        return
      }
      timer = window.setTimeout(() => {
        if (suspendedRef.current) {
          return
        }
        const quotable = readLatestQuotable(root)
        settleSelection(root, quotable)
        presentOffer(point, quotable)
      }, 0)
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
        selectionChanged = false
        if (offeredEndpointsRef.current !== null) {
          offeredEndpointsRef.current = readSelectionEndpoints(window.getSelection())
        }
        return
      }
      const selection = window.getSelection()
      const offered = offeredEndpointsRef.current
      if (offered !== null) {
        const current = readSelectionEndpoints(selection)
        if (!current || !endpointsEqual(offered, current)) {
          show(null)
          selectionChanged = selectionTouchesRoot(root, selection)
        }
        return
      }
      selectionChanged = selectionTouchesRoot(root, selection)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('selectionchange', onSelectionChange)
    window.addEventListener('mouseup', onMouseUp)
    document.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', close)
    const removeResizeListener = addViewportSizeChangeListener(close)
    return () => {
      closeRef.current = null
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
    <Popover open={!suspended && request !== null} onOpenChange={(open) => !open && dismiss()}>
      <PopoverAnchor virtualRef={virtualRef} />
      {!suspended && request ? (
        <PopoverContent
          ref={contentRef}
          align="start"
          side="top"
          sideOffset={6}
          collisionPadding={8}
          hideWhenDetached
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
          // Keeps the selection, and the focus, where they are until the quote is taken.
          onMouseDown={(event) => event.preventDefault()}
          // Never takes focus itself, so it must not keep the composer from taking it.
          data-focus-behavior="page"
        >
          <div className="p-0.5">
            <Button
              variant="ghost"
              size="xs"
              onClick={(event) => {
                // Taken or not (the composer may have locked since), the offer is spent.
                dismiss()
                onAdd(request.text, event.currentTarget.getBoundingClientRect())
              }}
            >
              <Quote />
              {t('components.native-chat.addSelectionToChat', 'Add to chat')}
            </Button>
          </div>
        </PopoverContent>
      ) : null}
    </Popover>
  )
}
