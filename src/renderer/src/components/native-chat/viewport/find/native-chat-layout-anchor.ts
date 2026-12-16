import { readingLineAt, type ReadingLine } from './native-chat-reading-line'
import { observeElementsResize } from '@/lib/dom/shared-resize-observer'
import type { NativeChatTranscriptWindow } from '../virtualization/native-chat-transcript-window-types'

export type NativeChatLayoutAnchor =
  | { messageId: string; offset: number; rowOffset?: number; line?: ReadingLine }
  | { element: HTMLElement; top: number }

type Layout = Pick<NativeChatTranscriptWindow, 'viewport' | 'virtualItems'>

export function textSizeChanged(before?: Layout['viewport'], next?: Layout['viewport']): boolean {
  const a = before?.typography
  const b = next?.typography
  return a?.spacingScale !== b?.spacingScale || a?.lineHeightPx !== b?.lineHeightPx
}

// The browser can deliver the shrink scroll before the virtualizer sees a wider pane.
export function captureClampedResize(
  transcript: HTMLElement | null,
  before: Layout | undefined,
  next: Layout & Pick<NativeChatTranscriptWindow, 'readerInputVersion'>
): { anchor: NativeChatLayoutAnchor; version: number } | undefined {
  if (!before?.viewport.width || before.viewport.offset <= next.viewport.offset) {
    return
  }
  const scroll = transcript?.closest('[data-native-chat-scroll]')
  if (
    !scroll ||
    next.viewport.width === scroll.clientWidth ||
    before.viewport.offset <= scroll.scrollHeight - scroll.clientHeight
  ) {
    return
  }
  const anchor = captureNativeChatLayoutAnchor(transcript, 'zoom', before, true)
  return anchor ? { anchor, version: next.readerInputVersion() } : undefined
}

export function captureNativeChatLayoutAnchor(
  transcript: HTMLElement | null,
  mode: 'find' | 'zoom' | 'hide',
  previous?: Layout,
  clamped = false
): NativeChatLayoutAnchor | null {
  const scroll = transcript?.closest('[data-native-chat-scroll]')
  if (!transcript || !scroll || !scroll.clientHeight) {
    return null
  }
  const bounds = scroll.getBoundingClientRect()
  // A simultaneous resize may have wrapped earlier rows before React takes its font-change snapshot.
  const beforeResize =
    mode === 'zoom' && previous?.viewport.width && previous.viewport.width !== scroll.clientWidth
      ? previous.virtualItems
      : undefined
  let offset = scroll.scrollTop
  if (beforeResize && previous) {
    const measured = previous.viewport.offset
    if (clamped || offset + scroll.clientHeight >= scroll.scrollHeight - 1) {
      // Widening a short list can clamp scrollTop before the virtualizer gets the resize.
      offset = Math.max(offset, measured)
    } else if (Math.round(measured) === offset) {
      // Rounding a fractional scroll target again on each resize can drift a pixel per zoom cycle.
      offset = measured
    }
  }
  const position = (row: HTMLElement): { top: number; bottom: number } => {
    const item = beforeResize?.find((item) => item.key === row.dataset.nativeChatRowKey)
    if (item) {
      return { top: item.start - offset, bottom: item.end - offset }
    }
    return relativePosition(row, bounds.top)
  }
  const offsetOf = (top: number): number => (mode === 'zoom' ? -Math.round(top) : -top)
  const focused = transcript.ownerDocument.activeElement
  if (mode === 'zoom' && focused instanceof HTMLElement && transcript.contains(focused)) {
    const box = focused.getBoundingClientRect()
    const row = focused.closest<HTMLElement>('[data-native-chat-row-key]')
    let top = box.top - bounds.top
    if (beforeResize && row) {
      const start = position(row).top
      const inset = focusInsets.get(focused) ?? box.top - row.getBoundingClientRect().top
      top = start + inset
    }
    if (top >= 0 && top + box.height <= bounds.height) {
      return { element: focused, top: Math.round(top) }
    }
  }
  for (const row of transcript.querySelectorAll<HTMLElement>(
    ':scope > [data-native-chat-row-key]'
  )) {
    const box = position(row)
    if (box.bottom <= 0) {
      continue
    }
    for (const member of row.querySelectorAll<HTMLElement>('[data-native-chat-bot-fold-member]')) {
      const rect =
        (beforeResize ? measuredMember(member, box.top) : null) ??
        relativePosition(member, bounds.top)
      if (rect.bottom <= 0) {
        continue
      }
      const messageId = member.dataset.nativeChatBotFoldMember
      if (rect.top <= 0 && messageId) {
        // A reflow can unmount the inner window. Use the group position until the member is drawn.
        const anchor = { messageId, offset: offsetOf(rect.top) }
        return mode === 'find' ? anchor : { ...anchor, rowOffset: -box.top }
      }
      break
    }
    const messageId = row.dataset.nativeChatMessageId ?? row.dataset.nativeChatRowKey
    if (!messageId) {
      return null
    }
    const line =
      mode !== 'find' && box.top < 0 && box.bottom - box.top > bounds.height
        ? readingLineAt(scroll, row, -box.top, !!beforeResize)
        : undefined
    return { messageId, offset: offsetOf(box.top), line }
  }
  return null
}

function relativePosition(element: HTMLElement, offset: number): { top: number; bottom: number } {
  const box = element.getBoundingClientRect()
  return { top: box.top - offset, bottom: box.bottom - offset }
}

type UpdateBounds = { start: number; end: number }
type BoundsOf = (key: string) => UpdateBounds | undefined
const updateWindows = new WeakMap<HTMLElement, { boundsOf: BoundsOf; inset: number }>()
const focusInsets = new WeakMap<HTMLElement, number>()
const focusTargets = new WeakMap<HTMLElement, { top: number; version: number }>()

export function placeChatControl(
  layout: Pick<NativeChatTranscriptWindow, 'alignToViewportTop'> | undefined,
  control: HTMLElement,
  top: number
): void {
  // Use the folded member's drawn position. Summing offsetTop inside nested windows rounds at each level.
  const member = control.closest<HTMLElement>('[data-native-chat-bot-fold-member]')
  const inset = member
    ? control.getBoundingClientRect().top - member.getBoundingClientRect().top
    : 0
  layout?.alignToViewportTop(member ?? control, 'start', inset - top)
}

export function stableFocusTop(
  element: HTMLElement,
  scroll: HTMLElement,
  top: number,
  version: number | undefined
): number {
  const old = focusTargets.get(element)
  // Fractional row sizes can otherwise add a pixel on every trip across a layout breakpoint.
  const desired = old && old.version === version && Math.abs(old.top - top) <= 1 ? old.top : top
  const target = Math.min(Math.max(0, scroll.clientHeight - element.offsetHeight), desired)
  if (version !== undefined) {
    focusTargets.set(element, { top: target, version })
  }
  return target
}

/** Long groups use their inner virtualizer. Short groups draw every update at once. */
export function registerBotUpdateWindow(
  container: HTMLElement,
  virtualBounds?: BoundsOf
): () => void {
  const drawn = new Map<string, UpdateBounds>()
  const boundsOf = virtualBounds ?? ((key: string) => drawn.get(key))
  const previous = { boundsOf, inset: 0 }
  updateWindows.set(container, previous)
  const row = container.closest<HTMLElement>('[data-native-chat-row-key]')
  const measureFocus = (): void => {
    if (!row) {
      return
    }
    const active = container.ownerDocument.activeElement
    const member = active?.closest<HTMLElement>('[data-native-chat-bot-fold-member]')
    if (active instanceof HTMLElement && member && container.contains(member)) {
      focusInsets.set(active, active.getBoundingClientRect().top - row.getBoundingClientRect().top)
    }
  }
  const measure = (): void => {
    if (!row || !container.clientWidth) {
      return
    }
    const top = container.getBoundingClientRect().top
    previous.inset = top - row.getBoundingClientRect().top
    if (!virtualBounds) {
      drawn.clear()
      for (const member of container.querySelectorAll<HTMLElement>(
        '[data-native-chat-bot-fold-member]'
      )) {
        const key = member.dataset.nativeChatBotFoldMember
        if (key) {
          const box = member.getBoundingClientRect()
          drawn.set(key, { start: box.top - top, end: box.bottom - top })
        }
      }
    }
    measureFocus()
  }
  const stop = observeElementsResize(row ? [row, container] : [container], measure)
  container.addEventListener('focusin', measureFocus)
  return () => {
    stop()
    container.removeEventListener('focusin', measureFocus)
    updateWindows.delete(container)
  }
}

function measuredMember(
  member: HTMLElement,
  top: number
): { top: number; bottom: number } | undefined {
  const list = member.closest<HTMLElement>('[data-native-chat-bot-fold-children]')
  const group = list && updateWindows.get(list)
  const key = member.dataset.nativeChatBotFoldMember
  const item = key && group?.boundsOf(key)
  if (item && group) {
    const start = top + group.inset
    return { top: start + item.start, bottom: start + item.end }
  }
  return undefined
}

export function botUpdateMemberOffset(row: HTMLElement, messageId: string): number | undefined {
  const list = row.querySelector<HTMLElement>('[data-native-chat-bot-fold-children]')
  if (!list) {
    return undefined
  }
  const start = updateWindows.get(list)?.boundsOf(messageId)?.start
  return start === undefined
    ? undefined
    : list.getBoundingClientRect().top - row.getBoundingClientRect().top + start
}

/** When an expanded group remounts its rows, correct their placement before the browser paints. */
export function watchNativeChatReflow(
  transcript: HTMLElement | null,
  adjust: () => 'stop' | 'stable' | 'moving',
  finish: () => void
): { stop: () => void; measure: () => void } {
  // A batch of row mutations must not exhaust the frames needed for final measurements.
  let remaining = transcript ? 12 : 3
  let frames = transcript ? 6 : 3
  let settledFrames = 0
  const measure = (fromFrame: boolean): void => {
    if (!fromFrame && remaining-- <= 0) {
      return
    }
    const state = adjust()
    if (state === 'moving') {
      settledFrames = 0
    } else if (fromFrame) {
      settledFrames++
    }
    if (state === 'stop' || (fromFrame && --frames === 0) || settledFrames === 2) {
      finish()
    } else if (fromFrame) {
      frame = requestAnimationFrame(onFrame)
    }
  }
  const onFrame = (): void => measure(true)
  let frame = requestAnimationFrame(onFrame)
  const observer = transcript ? new MutationObserver(() => measure(false)) : null
  if (transcript) {
    observer?.observe(transcript, { subtree: true, childList: true, attributeFilter: ['style'] })
  }
  return {
    measure: () => measure(false),
    stop() {
      observer?.disconnect()
      cancelAnimationFrame(frame)
    }
  }
}
