import { Plugin, PluginKey, type Transaction } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import { flushSync } from 'react-dom'
import { readPrefersReducedMotion } from '@/hooks/theme/usePrefersReducedMotion'
import { invalidateNativeChatDockFit } from '../../pane/dock/native-chat-dock-fit'

const CLOSE = { duration: 170, easing: 'ease' }
const ROW_MOTION = { ...CLOSE, id: 'native-chat-attachment-removal' }
const gaps = new PluginKey<DecorationSet>('nativeChatAttachmentGaps')

// The editor deletes the reference immediately. Only its space survives until the next edit.
export const attachmentGaps = new Plugin<DecorationSet>({
  key: gaps,
  state: {
    init: () => DecorationSet.empty,
    apply: (tr) => tr.getMeta(gaps) ?? DecorationSet.empty
  },
  props: { decorations: (state) => gaps.getState(state) }
})

function closingGap(pos: number, width: number): Decoration {
  return Decoration.widget(pos, (view) => {
    const gap = view.dom.ownerDocument.createElement('span')
    gap.className = 'pointer-events-none inline-block w-0'
    gap.setAttribute('aria-hidden', 'true')
    const animation = gap.animate([{ width: `${width}px` }, { width: '0px' }], CLOSE)
    animation.onfinish = animation.oncancel = () => {
      if (gap.isConnected && !view.isDestroyed) {
        view.dispatch(view.state.tr.setMeta('addToHistory', false))
      }
    }
    return gap
  })
}

export function closeImageReferenceGaps(view: EditorView | null, tr: Transaction): void {
  if (!view?.dom.isConnected || view.composing || !view.dom.animate || readPrefersReducedMotion()) {
    return
  }
  const positions = new Set<number>()
  tr.mapping.maps.forEach((map, index) => {
    const rest = tr.mapping.slice(index + 1)
    map.forEach((_from, _to, pos) => positions.add(rest.map(pos)))
  })
  const before = tr.mapping.invert()
  const widgets: Decoration[] = []
  for (const pos of positions) {
    if (!tr.doc.resolve(pos).nodeAfter) {
      continue
    }
    // Measure the deleted range, including the space removed with the pill.
    const start = view.coordsAtPos(before.map(pos, -1), 1)
    const end = view.coordsAtPos(before.map(pos, 1), -1)
    if (start.bottom > end.top && end.bottom > start.top) {
      widgets.push(closingGap(pos, Math.abs(end.left - start.left)))
    }
  }
  if (widgets.length) {
    tr.setMeta(gaps, DecorationSet.create(tr.doc, widgets))
  }
}

function fadePreview(row: HTMLElement, tile: Element, rect: DOMRect, before: DOMRect): void {
  const face = tile.firstElementChild
  if (!face) {
    return
  }
  // Reuse only the detached preview contents. No live controls or second read of a revoked URL.
  const preview = row.ownerDocument.createElement('span')
  preview.className =
    'pointer-events-none absolute flex h-14 -translate-x-1/2 items-center justify-center overflow-hidden rounded-md border border-border bg-chat-canvas'
  preview.setAttribute('aria-hidden', 'true')
  preview.inert = true
  preview.style.aspectRatio = `${rect.width} / ${rect.height}`
  preview.style.left = `${rect.left - before.left + rect.width / 2}px`
  preview.style.top = `${rect.top - before.top}px`
  preview.style.maxHeight = `calc(100% - ${preview.style.top})`
  preview.append(...face.childNodes)
  row.prepend(preview)
  const fade = preview.animate(
    [
      { opacity: 1, transform: 'scale(1)' },
      { opacity: 0, transform: 'scale(.85)' }
    ],
    { duration: 100, easing: 'ease-out', fill: 'forwards' }
  )
  fade.onfinish = fade.oncancel = () => preview.remove()
}

export function removeComposerAttachment(card: HTMLElement | null, remove: () => void): void {
  const row = card?.querySelector<HTMLElement>('[data-native-chat-composer-attachments]')
  if (!row?.animate || readPrefersReducedMotion()) {
    remove()
    if (row) {
      invalidateNativeChatDockFit(row)
    }
    return
  }
  const before = row.getBoundingClientRect()
  const tiles = Array.from(row.querySelectorAll(':scope > div'), (tile) => ({
    tile,
    rect: tile.getBoundingClientRect()
  }))
  // Repeated clicks start from the positions currently on screen.
  for (const animation of row.getAnimations({ subtree: true })) {
    if (animation.id === ROW_MOTION.id) {
      animation.cancel()
    }
  }
  flushSync(remove)
  if (!row.isConnected) {
    return
  }
  const after = row.getBoundingClientRect()
  const height = row.hasAttribute('data-native-chat-composer-attachments') ? after.height : 0
  const destinations = tiles.map(({ tile }) =>
    tile.isConnected ? tile.getBoundingClientRect() : null
  )
  if (before.height > height) {
    // Fit the dock once at the settled height, including after rapid removals.
    const collapse = row.animate(
      [{ minHeight: `${before.height}px` }, { minHeight: `${height}px` }],
      ROW_MOTION
    )
    row.setAttribute('data-native-chat-dock-animating', '')
    collapse.onfinish = collapse.oncancel = () => {
      if (!row.getAnimations().some((animation) => animation.id === ROW_MOTION.id)) {
        row.removeAttribute('data-native-chat-dock-animating')
        invalidateNativeChatDockFit(row)
      }
    }
  }
  tiles.forEach(({ tile, rect }, index) => {
    const current = destinations[index]
    if (!current) {
      fadePreview(row, tile, rect, before)
    } else if (Math.abs(rect.top - before.top - (current.top - after.top)) > 1) {
      // Bring a wrapped tile in from its own edge, without crossing its neighbors.
      const edge = Math.sign(current.left - rect.left) * 100
      tile.animate(
        [
          { opacity: 0, transform: `translateX(${edge}%)` },
          { opacity: 1, transform: 'none' }
        ],
        ROW_MOTION
      )
    } else if (rect.left !== current.left) {
      tile.animate(
        [{ transform: `translateX(${rect.left - current.left}px)` }, { transform: 'none' }],
        ROW_MOTION
      )
    }
  })
}
