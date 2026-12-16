import { observeElementsResize } from '@/lib/dom/shared-resize-observer'
import type { NativeChatTranscriptWindow } from '../virtualization/native-chat-transcript-window-types'

export type NativeChatLayoutAnchor =
  | { messageId: string; offset: number; rowOffset?: number }
  | { element: HTMLElement; top: number }

export function captureNativeChatLayoutAnchor(
  transcript: HTMLElement | null,
  mode: 'find' | 'zoom' | 'hide',
  previous?: Pick<NativeChatTranscriptWindow, 'viewport' | 'virtualItems'>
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
  // Widening a short list can clamp scrollTop before the virtualizer gets the resize.
  const offset =
    beforeResize && scroll.scrollTop + scroll.clientHeight >= scroll.scrollHeight - 1
      ? Math.max(scroll.scrollTop, previous?.viewport.offset ?? 0)
      : scroll.scrollTop
  const position = (row: HTMLElement): { top: number; bottom: number } => {
    const item = beforeResize?.find((item) => item.key === row.dataset.nativeChatRowKey)
    if (item) {
      return { top: item.start - offset, bottom: item.end - offset }
    }
    return relativePosition(row, bounds.top)
  }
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
        const anchor = { messageId, offset: mode === 'zoom' ? -Math.round(rect.top) : -rect.top }
        return mode === 'find' ? anchor : { ...anchor, rowOffset: -box.top }
      }
      break
    }
    const messageId = row.dataset.nativeChatMessageId ?? row.dataset.nativeChatRowKey
    return messageId ? { messageId, offset: -box.top } : null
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
