import type React from 'react'
import {
  dropPluginPageAt,
  movePluginPageIntoMore,
  type PluginPageLayout,
  type PluginPageMove
} from './plugin-page-arrangement'
import { focusPluginPageIcon, savePluginPageMove } from './plugin-pages'

const DRAG_START_PX = 5

/**
 * Drags a plugin page icon along its row or rail. Nothing renders while dragging and every box is read once, at
 * pickup. Only the icons' own span and the "…" button accept a drop; anywhere else, Esc, or the same place saves
 * nothing. Pointer capture keeps the gesture when it crosses an open plugin page's frame.
 */
export function startPluginPageDrag(
  event: React.PointerEvent<HTMLElement>,
  layout: PluginPageLayout,
  vertical: boolean
): void {
  const group = event.currentTarget
  const icon =
    event.target instanceof Element
      ? event.target.closest<HTMLElement>('button[data-plugin-page]')
      : null
  const id = icon?.dataset.pluginPage
  if (event.button !== 0 || event.ctrlKey || !icon || !id || !group.contains(icon)) {
    return
  }
  const icons = [...group.querySelectorAll<HTMLElement>('button[data-plugin-page]')]
  const more = group.querySelector<HTMLElement>(
    '[data-plugin-pages-more], [data-app-rail-item="more"]'
  )
  const boxes = icons.map((element) => element.getBoundingClientRect())
  const moreBox = more?.getBoundingClientRect()
  const [first] = boxes
  const last = boxes.at(-1) ?? first
  const [startX, startY] = [event.clientX, event.clientY]
  const inside = (box: DOMRect, x: number, y: number): boolean =>
    x >= box.left && x <= box.right && y >= box.top && y <= box.bottom
  const span = new DOMRect(first.left, first.top, last.right - first.left, last.bottom - first.top)
  const listening = new AbortController()
  const { signal } = listening
  const isDragPointer = ({ pointerId }: PointerEvent): boolean => pointerId === event.pointerId
  let dragging = false
  let move: PluginPageMove | null = null

  const mark = (target: HTMLElement | null, place: 'before' | 'after' | 'into'): void => {
    for (const element of [...icons, more]) {
      if (element !== target) {
        element?.removeAttribute('data-drop')
      }
    }
    target?.setAttribute('data-drop', place)
  }
  const track = (x: number, y: number): void => {
    icon.style.translate = vertical ? `0 ${y - startY}px` : `${x - startX}px 0`
    if (moreBox && inside(moreBox, x, y)) {
      move = movePluginPageIntoMore(layout, id)
      mark(move ? more : null, 'into')
      return
    }
    move = null
    if (!inside(span, x, y)) {
      mark(null, 'before')
      return
    }
    const slot = boxes.filter((box) =>
      vertical ? box.top + box.height / 2 < y : box.left + box.width / 2 < x
    ).length
    move = dropPluginPageAt(layout, id, slot)
    const at = move.visible.indexOf(id)
    const from = layout.visible.indexOf(id)
    mark(at === from ? null : icons[at], at > from ? 'after' : 'before')
  }
  const finish = (commit: boolean): void => {
    listening.abort()
    icon.style.translate = ''
    icon.removeAttribute('data-dragging')
    mark(null, 'before')
    if (dragging && commit && savePluginPageMove(layout, id, move)) {
      focusPluginPageIcon(id)
    }
  }
  // The release, even one after Esc, also clicks the captured icon; a drag must not open its page.
  const swallowReleaseClick = (): void => {
    const swallow = (click: MouseEvent): void => click.stopPropagation()
    group.addEventListener('click', swallow, { capture: true })
    const release = new AbortController()
    const unblock = (): void => {
      release.abort()
      group.removeEventListener('click', swallow, { capture: true })
    }
    const stopOnRelease = (other: PointerEvent): void => {
      if (isDragPointer(other)) {
        setTimeout(unblock, 0)
      }
    }
    window.addEventListener('pointerup', stopOnRelease, { signal: release.signal })
    window.addEventListener('pointercancel', stopOnRelease, { signal: release.signal })
    // A window that lost focus may see the release late or never, so the next press also ends the wait.
    window.addEventListener(
      'blur',
      () => {
        const next = { signal: release.signal, capture: true }
        window.addEventListener('pointerdown', unblock, next)
        window.addEventListener('keydown', unblock, next)
      },
      { signal: release.signal }
    )
  }
  window.addEventListener(
    'pointermove',
    (moved) => {
      if (!isDragPointer(moved)) {
        return
      }
      const { clientX, clientY } = moved
      if (!dragging && Math.hypot(clientX - startX, clientY - startY) > DRAG_START_PX) {
        dragging = true
        icon.setPointerCapture(event.pointerId)
        icon.setAttribute('data-dragging', '')
        swallowReleaseClick()
      }
      if (dragging) {
        track(clientX, clientY)
      }
    },
    { signal }
  )
  window.addEventListener(
    'pointerup',
    (released) => {
      if (!isDragPointer(released)) {
        return
      }
      if (dragging) {
        track(released.clientX, released.clientY)
      }
      finish(true)
    },
    { signal }
  )
  window.addEventListener(
    'pointercancel',
    (cancelled) => {
      if (isDragPointer(cancelled)) {
        finish(false)
      }
    },
    { signal }
  )
  window.addEventListener('blur', () => finish(false), { signal })
  window.addEventListener(
    'keydown',
    (key) => {
      if (dragging && key.key === 'Escape') {
        // The open page's own Esc would close it.
        key.preventDefault()
        key.stopPropagation()
        finish(false)
      }
    },
    { signal, capture: true }
  )
}
