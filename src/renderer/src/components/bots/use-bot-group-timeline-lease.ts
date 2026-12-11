import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import { APP_MENU_SELECTION_ACTION_EVENT } from '@/lib/app-commands/app-menu-selection-actions'
import type { BotGroupTimelineElements } from './bot-group-timeline-elements'
import type { BotGroupRoomViewport } from './use-bot-transcript-follow'

const EDGE_PX = 24
const CONTROLS =
  'button, a, input, textarea, select, summary, [role="button"], [contenteditable="true"]'
const EDITABLE = 'input, textarea, select, [contenteditable="true"]'
const NAV_KEYS = new Set(['PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown', ' '])

export function useBotGroupTimelineLease() {
  const [compatibility, setCompatibility] = useState<'selection' | 'focus' | null>(null)
  const hadSelection = useRef(false)
  const [pins, setPins] = useState<ReadonlySet<string>>(() => new Set())
  const controls = useRef(new Set<string>())
  const drag = useRef<{ key: string; x: number; y: number } | null>(null)
  return { compatibility, setCompatibility, hadSelection, pins, setPins, controls, drag }
}

type Lease = ReturnType<typeof useBotGroupTimelineLease>

export function useBotGroupTimelineInput({
  viewport,
  elements,
  startSpacer,
  endSpacer,
  lease,
  complete,
  active,
  holdReadingRow,
  cancelCorrection
}: {
  viewport: BotGroupRoomViewport
  elements: BotGroupTimelineElements
  startSpacer: RefObject<HTMLDivElement | null>
  endSpacer: RefObject<HTMLDivElement | null>
  lease: Lease
  complete: boolean
  active: boolean
  holdReadingRow: () => void
  cancelCorrection: () => void
}) {
  useLayoutEffect(() => {
    const scroller = viewport.scroller()
    const content = viewport.column()
    if (!scroller || !content) {
      return
    }
    const scope = scroller.closest('[data-native-chat-root]') ?? scroller
    const doc = scroller.ownerDocument
    const win = doc.defaultView
    const controller = new AbortController()
    const options = { capture: true, signal: controller.signal }
    const local = (node: Node | null) =>
      node && content.contains(node) ? elements.key(node) : undefined
    const takeLease = (kind: 'selection' | 'focus' = 'selection') => {
      if (!lease.compatibility || (lease.compatibility === 'focus' && kind === 'selection')) {
        lease.hadSelection.current = doc.getSelection()?.isCollapsed === false
        flushSync(() => {
          holdReadingRow()
          lease.setCompatibility(kind)
        })
      }
    }
    const ownsSelectAll = (target: EventTarget | null) =>
      target instanceof Element &&
      !target.closest(EDITABLE) &&
      !(target instanceof HTMLElement && target.isContentEditable) &&
      (target === scope || scroller.contains(target))
    win?.addEventListener(
      APP_MENU_SELECTION_ACTION_EVENT,
      (event) => {
        if (
          active &&
          !event.defaultPrevented &&
          event instanceof CustomEvent &&
          event.detail === 'select-all' &&
          ownsSelectAll(doc.activeElement)
        ) {
          // Commit the full list before the unclaimed command reaches native Select All.
          takeLease()
        }
      },
      options
    )
    const releaseLease = () => {
      holdReadingRow()
      lease.hadSelection.current = false
      lease.setCompatibility(null)
    }
    const updatePins = (selection: Selection | null) => {
      const next = new Set(lease.controls.current)
      if (lease.drag.current) {
        next.add(lease.drag.current.key)
      }
      if (selection) {
        for (const node of [selection.anchorNode, selection.focusNode]) {
          const key = local(node)
          if (key !== undefined) {
            next.add(key)
          }
        }
      }
      lease.setPins((prior) =>
        prior.size === next.size && [...next].every((key) => prior.has(key)) ? prior : next
      )
    }
    const pinControl = (target: EventTarget | null) => {
      const key = target instanceof Node ? local(target) : undefined
      if (key !== undefined && !lease.controls.current.has(key)) {
        // Mutable row/disclosure state and focus cannot be evicted during this gated room view.
        lease.controls.current.add(key)
        updatePins(doc.getSelection())
      }
    }
    content.addEventListener('focusin', (event) => pinControl(event.target), options)
    scroller.addEventListener(
      'pointerdown',
      (event) => {
        if (!event.isTrusted || event.button !== 0 || !(event.target instanceof Element)) {
          return
        }
        if (event.target === scroller) {
          cancelCorrection()
        }
        if (event.pointerType && event.pointerType !== 'mouse') {
          takeLease('focus')
          return
        }
        if (event.target === startSpacer.current || event.target === endSpacer.current) {
          // The pointer hit an omitted slot, not the text that the complete transcript would hit.
          takeLease('focus')
          event.preventDefault()
          return
        }
        const key = local(event.target)
        if (key === undefined) {
          return
        }
        if (event.target.closest(CONTROLS)) {
          pinControl(event.target)
          return
        }
        const selection = doc.getSelection()
        if (event.shiftKey && selection?.anchorNode && local(selection.anchorNode) === undefined) {
          takeLease()
        }
        lease.drag.current = { key, x: event.clientX, y: event.clientY }
      },
      options
    )
    win?.addEventListener(
      'pointermove',
      (event) => {
        const drag = lease.drag.current
        if (!event.isTrusted || !drag || !(event.buttons & 1) || complete) {
          return
        }
        if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 6) {
          return
        }
        const bounds = scroller.getBoundingClientRect()
        if (
          event.clientY <= bounds.top + EDGE_PX ||
          event.clientY >= bounds.bottom - EDGE_PX ||
          event.target === startSpacer.current ||
          event.target === endSpacer.current
        ) {
          takeLease()
        }
      },
      options
    )
    win?.addEventListener(
      'contextmenu',
      (event) => {
        if (
          event.isTrusted &&
          event.target instanceof Element &&
          scroller.contains(event.target) &&
          !event.target.closest(EDITABLE)
        ) {
          takeLease('focus')
        }
      },
      options
    )
    const finishDrag = () => {
      lease.drag.current = null
      updatePins(doc.getSelection())
    }
    win?.addEventListener('pointerup', finishDrag, options)
    win?.addEventListener('pointercancel', finishDrag, options)
    win?.addEventListener(
      'keydown',
      (event) => {
        if (!event.isTrusted || !(event.target instanceof Element)) {
          return
        }
        // Lease before Tab can move into a row from the composer or a sibling control.
        if (event.key === 'Tab' && scope.contains(event.target)) {
          takeLease('focus')
          return
        }
        if (
          active &&
          (event.metaKey || event.ctrlKey) &&
          event.key.toLowerCase() === 'a' &&
          ownsSelectAll(event.target)
        ) {
          takeLease()
          return
        }
        if (!scroller.contains(event.target) || event.target.closest(EDITABLE)) {
          return
        }
        if (
          !event.shiftKey &&
          !event.altKey &&
          !event.metaKey &&
          !event.ctrlKey &&
          NAV_KEYS.has(event.key)
        ) {
          cancelCorrection()
        }
        const selection = doc.getSelection()
        const focus = local(selection?.focusNode ?? null)
        const rows = elements.in(content)
        const atEdge = focus !== undefined && (focus === rows[0]?.key || focus === rows.at(-1)?.key)
        if (
          event.shiftKey &&
          (['PageUp', 'PageDown', 'Home', 'End'].includes(event.key) ||
            (event.key.startsWith('Arrow') && atEdge))
        ) {
          takeLease()
        }
      },
      options
    )
    doc.addEventListener(
      'selectionchange',
      () => {
        const selection = doc.getSelection()
        if (!selection || selection.isCollapsed) {
          if (
            lease.compatibility === 'selection' &&
            lease.hadSelection.current &&
            !lease.drag.current
          ) {
            releaseLease()
          }
          if (lease.compatibility === 'focus' && !scroller.contains(doc.activeElement)) {
            releaseLease()
          }
        } else if (lease.compatibility === 'selection') {
          lease.hadSelection.current = true
        }
        updatePins(selection)
      },
      options
    )
    scroller.addEventListener(
      'focusout',
      (event) => {
        if (
          lease.compatibility &&
          doc.getSelection()?.isCollapsed &&
          !(event.relatedTarget instanceof Node && scroller.contains(event.relatedTarget))
        ) {
          releaseLease()
        }
      },
      options
    )
    return () => controller.abort()
  })
}
