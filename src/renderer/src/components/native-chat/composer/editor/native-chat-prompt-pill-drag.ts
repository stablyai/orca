import { TextSelection } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import { translate } from '@/i18n/i18n'
import { ImageOrderStep } from './native-chat-image-history'
import { imagePill, movePromptPill, type PromptPill } from './native-chat-prompt-pill-move'
import { SIDE_CHAT_NODE } from '@/store/native-chat/drafts/native-chat-prompt-document-text'

const PILL = '[data-variant="promptPill"][draggable=true]'
const IMAGE = '[data-composer-image]'

type Source = {
  element: HTMLElement
  imageId?: string
  pill: PromptPill | null
}

type Cursor = { left: number; top: number; bottom: number }
type Destination = Cursor & ({ pos: number } | { order: string[]; from: number; to: number })

function composerRoot(element: Element): HTMLElement | null {
  return (
    element.closest<HTMLElement>('[data-native-chat-composer-scope]') ??
    element.closest<HTMLElement>('[data-native-chat-prompt-editor]')
  )
}

function dragSource(view: EditorView, root: HTMLElement, event: DragEvent): Source | null {
  const { target, dataTransfer } = event
  // Chromium starts a drag on the text node inside an already selected pill.
  const element = target instanceof Text ? target.parentElement : target
  if (
    !(element instanceof Element) ||
    !dataTransfer ||
    event.defaultPrevented ||
    composerRoot(element) !== root
  ) {
    return null
  }
  const thumbnail = element.closest<HTMLElement>(IMAGE)
  const id = thumbnail?.dataset.composerImage
  if (thumbnail?.draggable && id) {
    // Leave the image's native drag data intact for export outside this composer.
    const pill = thumbnail.dataset.imageNumber
      ? imagePill(view.state, id, thumbnail.ariaBusy === 'true')
      : null
    return { element: thumbnail, imageId: id, pill }
  }
  const source = element.closest<HTMLElement>(PILL)
  if (!source || !view.dom.contains(source)) {
    return null
  }
  const from = view.posAtDOM(source, 0)
  const node = view.state.doc.nodeAt(from)
  if (!view.editable || view.composing || !node?.isAtom || node.isText || !node.isInline) {
    event.preventDefault()
    return null
  }
  // Keep ProseMirror from exporting a selection or serializing a private attachment token.
  event.stopPropagation()
  dataTransfer.clearData()
  dataTransfer.effectAllowed = 'move'
  dataTransfer.setData('application/x-orca-prompt-pill', 'move')
  const rect = source.getBoundingClientRect()
  dataTransfer.setDragImage(source, event.clientX - rect.left, rect.height + 4)
  return { element: source, imageId: source.dataset.nativeChatImageReference, pill: { node, from } }
}

// A drop near the centre of a neighbour should swap the pair in either direction.
function dropAfter(rect: DOMRect, x: number, rtl: boolean, forward?: boolean): boolean {
  const offset = rtl ? rect.right - x : x - rect.left
  return offset > rect.width * (forward === undefined ? 0.5 : forward ? 0.4 : 0.6)
}

function textTarget(
  view: EditorView,
  event: DragEvent,
  pill?: PromptPill
): (Cursor & { pos: number }) | null {
  const { doc } = view.state
  const { clientX: left, clientY: top } = event
  const over = event.target instanceof Element ? event.target.closest(PILL) : null
  let pos: number
  if (over) {
    const rect = over.getBoundingClientRect()
    const rtl = getComputedStyle(over.closest('p') ?? view.dom).direction === 'rtl'
    pos = view.posAtDOM(over, 0)
    if (dropAfter(rect, left, rtl, pill?.from != null ? pos > pill.from : undefined)) {
      pos++
    }
  } else {
    const hit = view.posAtCoords({ left, top })
    if (!hit) {
      return null
    }
    pos = TextSelection.near(doc.resolve(hit.pos)).from
  }
  if (doc.resolve(pos).nodeAfter?.type.name === SIDE_CHAT_NODE) {
    pos++
  }
  if (pill?.from != null && (pos === pill.from || pos === pill.from + pill.node.nodeSize)) {
    return null
  }
  // A wrap has two visual positions for the same offset.
  let rect = view.coordsAtPos(pos)
  if (top < rect.top || top > rect.bottom) {
    const previous = view.coordsAtPos(pos, -1)
    if (Math.abs(previous.top - top) < Math.abs(rect.top - top)) {
      rect = previous
    }
  }
  return { pos, left: rect.left, top: rect.top, bottom: rect.bottom }
}

function rowTarget(row: Element, event: DragEvent, id: string): Destination | null {
  const images = Array.from(row.querySelectorAll<HTMLElement>(IMAGE))
  const order = images.map((image) => image.dataset.composerImage!)
  const from = order.indexOf(id)
  if (!images[from]?.draggable || images.length < 2) {
    return null
  }
  const rects = images.map((image) => image.getBoundingClientRect())
  const style = getComputedStyle(row)
  const rtl = style.direction === 'rtl'
  const gap = Number.parseFloat(style.columnGap) / 2
  const rowGap = Number.parseFloat(style.rowGap) / 2
  let to = rects.findIndex((rect) => event.clientY < rect.bottom + rowGap)
  if (to === -1) {
    to = rects.length - 1
  }
  const first = rects[to]
  while (rects[to]?.top === first.top && dropAfter(rects[to], event.clientX, rtl, to > from)) {
    to++
  }
  // Count unresolved slots in the move, but don't offer a swap with a potential file reference.
  const crossed = to > from ? images.slice(from + 1, to) : images.slice(to, from)
  if (!crossed.some((image) => image.draggable)) {
    return null
  }
  const atEnd = rects[to]?.top !== first.top
  const edge = atEnd ? rects[to - 1] : rects[to]
  const left = atEnd !== rtl ? edge.right + gap : edge.left - gap
  // Stay clear of the remove buttons overhanging the top corners.
  const inset = first.height / 4
  return {
    left,
    top: first.top + inset,
    bottom: first.bottom - inset,
    order,
    from,
    to: to > from ? to - 1 : to
  }
}

function dropTarget(
  view: EditorView,
  item: Element,
  e: DragEvent,
  source: Source
): Destination | null {
  const row = item.closest('[data-native-chat-composer-attachments]')
  const destination =
    row && source.imageId
      ? rowTarget(row, e, source.imageId)
      : source.pill && view.dom.contains(item)
        ? textTarget(view, e, source.pill)
        : null
  return visibleTarget(row ?? view.dom, destination)
}

function visibleTarget<T extends Cursor>(surface: Element, destination: T | null): T | null {
  if (!destination) {
    return null
  }
  // Both text and thumbnails can scroll during a drag.
  const bounds = surface.getBoundingClientRect()
  destination.top = Math.max(bounds.top, destination.top)
  destination.bottom = Math.min(bounds.bottom, destination.bottom)
  return destination.top < destination.bottom ? destination : null
}

function createDropCursor(view: EditorView): HTMLElement {
  const marker = view.dom.ownerDocument.createElement('span')
  marker.setAttribute('aria-hidden', 'true')
  marker.dataset.dropCursor = ''
  marker.className =
    'pointer-events-none absolute z-10 w-0.5 -translate-x-1/2 rounded-full bg-theme-accent before:absolute before:-top-0.5 before:left-1/2 before:size-1.5 before:-translate-x-1/2 before:rounded-full before:bg-inherit forced-colors:forced-color-adjust-none forced-colors:bg-[Highlight]'
  return marker
}

function placeDropCursor(view: EditorView, target: Cursor, marker: HTMLElement): void {
  const origin = view.dom.parentElement!.getBoundingClientRect()
  marker.style.left = `${target.left - origin.left}px`
  marker.style.top = `${target.top - origin.top}px`
  marker.style.height = `${target.bottom - target.top}px`
  if (marker.parentElement !== view.dom.parentElement) {
    view.dom.after(marker)
  }
}

/** The pane owns file drags. Only an accepted drop moves the real insertion point. */
export function positionPromptFileDrop(
  view: EditorView,
  event: DragEvent,
  marker?: HTMLElement
): HTMLElement | undefined {
  if (
    !view.editable ||
    view.composing ||
    !(event.target instanceof Node) ||
    !view.dom.contains(event.target)
  ) {
    return
  }
  const target = visibleTarget(view.dom, textTarget(view, event))
  if (!target) {
    return
  }
  if (event.type === 'drop') {
    const { tr, doc } = view.state
    view.dispatch(tr.setSelection(TextSelection.create(doc, target.pos)))
    return
  }
  const cursor = marker ?? createDropCursor(view)
  placeDropCursor(view, target, cursor)
  return cursor
}

function moveImage(view: EditorView, order: string[], from: number, to: number): void {
  const next = order.toSpliced(from, 1).toSpliced(to, 0, order[from])
  view.dispatch(view.state.tr.step(new ImageOrderStep(order, next)).setMeta('uiEvent', 'drop'))
}

function commitDrop(view: EditorView, source: Source, destination: Destination): void {
  if ('order' in destination) {
    moveImage(view, destination.order, destination.from, destination.to)
  } else if (source.pill) {
    const tr = movePromptPill(view.state, source.pill, destination.pos)
    if (tr) {
      view.dispatch(tr)
    }
  }
  view.focus()
}

function moveFocusedImage(
  view: EditorView,
  root: HTMLElement,
  event: KeyboardEvent,
  announce: (message: string) => void
): void {
  const { target, key } = event
  if (
    !(target instanceof HTMLButtonElement) ||
    !target.dataset.composerImage ||
    !target.draggable ||
    !event.shiftKey ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    (key !== 'ArrowLeft' && key !== 'ArrowRight') ||
    event.defaultPrevented ||
    event.isComposing ||
    view.composing ||
    !view.editable ||
    composerRoot(target) !== root
  ) {
    return
  }
  const row = target.closest('[data-native-chat-composer-attachments]')
  if (!row) {
    return
  }
  const images = Array.from(row.querySelectorAll<HTMLElement>(IMAGE))
  const from = images.indexOf(target)
  const rtl = getComputedStyle(row).direction === 'rtl'
  const step = (key === 'ArrowLeft') === rtl ? 1 : -1
  let to = from + step
  while (images[to] && !images[to].draggable) {
    to += step
  }
  event.preventDefault()
  event.stopPropagation()
  if (!images[to]) {
    return
  }
  moveImage(
    view,
    images.map((image) => image.dataset.composerImage!),
    from,
    to
  )
  announce(
    translate(
      'components.native-chat.composer.imageMoved',
      'Image moved to position {{position}} of {{total}}.',
      {
        position: to + 1,
        total: images.length
      }
    )
  )
  // A DOM move can blur the focused thumbnail. Don't take focus back from another control.
  requestAnimationFrame(() => {
    if (target.isConnected && target.ownerDocument.activeElement === target.ownerDocument.body) {
      target.focus()
    }
  })
}

/** Keep moves local to the mounted draft. The editor is re-used when switching chats. */
export function bindPromptPillDrag(
  view: EditorView,
  announce: (message: string) => void
): () => void {
  const root = composerRoot(view.dom) ?? view.dom
  const win = view.dom.ownerDocument.defaultView ?? window
  let end: (() => void) | undefined
  const start = (event: DragEvent): void => {
    const source = dragSource(view, root, event)
    if (!source) {
      return
    }
    end?.()
    const { doc } = view.state
    const controller = new AbortController()
    const options = { capture: true, signal: controller.signal }
    const marker = createDropCursor(view)
    const pairedAttribute = source.element.matches(IMAGE)
      ? 'data-native-chat-image-reference'
      : 'data-composer-image'
    const pair = source.imageId
      ? root.querySelector(`[${pairedAttribute}="${CSS.escape(source.imageId)}"]`)
      : null
    const clear = (): void => {
      controller.abort()
      marker.remove()
      source.element.removeAttribute('data-dragging')
      pair?.removeAttribute('data-drag-pair')
      end = undefined
    }
    end = clear
    // Let the browser snapshot the opaque source before dimming it.
    win.requestAnimationFrame(() => {
      if (controller.signal.aborted) {
        return
      }
      if (event.defaultPrevented) {
        clear()
      } else {
        source.element.setAttribute('data-dragging', '')
        pair?.setAttribute('data-drag-pair', '')
      }
    })

    const handle = (e: DragEvent): void => {
      const item = e.target
      const dropping = e.type === 'drop'
      if (!(item instanceof Element) || composerRoot(item) !== root) {
        marker.remove()
        if (dropping) {
          clear()
        }
        return
      }
      // A thumbnail can also advertise Files. Claim it before the pane's external-file overlay.
      e.stopPropagation()
      e.preventDefault()
      const canMove =
        view.editable && !view.composing && source.element.isConnected && view.state.doc === doc
      const destination = canMove ? dropTarget(view, item, e, source) : null
      if (e.dataTransfer) {
        e.dataTransfer.dropEffect = destination ? 'move' : 'none'
      }
      if (dropping) {
        clear()
        if (destination) {
          commitDrop(view, source, destination)
        }
      } else if (destination) {
        placeDropCursor(view, destination, marker)
      } else {
        marker.remove()
      }
    }
    win.addEventListener('dragenter', handle, options)
    win.addEventListener('dragover', handle, options)
    win.addEventListener('drop', handle, options)
    win.addEventListener(
      'dragleave',
      (e) => {
        if (!(e.relatedTarget instanceof Node) || !root.contains(e.relatedTarget)) {
          marker.remove()
        }
      },
      options
    )
    win.addEventListener('dragend', clear, options)
    win.addEventListener('pointerdown', clear, options)
    win.addEventListener('blur', clear, { signal: controller.signal })
  }
  const onKey = (event: KeyboardEvent): void => moveFocusedImage(view, root, event, announce)
  root.addEventListener('keydown', onKey)
  root.addEventListener('dragstart', start, true)
  return () => {
    end?.()
    root.removeEventListener('keydown', onKey)
    root.removeEventListener('dragstart', start, true)
  }
}
