import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { WindowDropPill } from '@/app-shell/chrome/WindowDropHighlightOverlay'
import { translate } from '@/i18n/i18n'
import { FLOATING_DRAG_ROW_FRAME_NAME } from '../../../../../shared/window-ownership/floating-drag-row-contract'

export type FloatingDragRowPreview = {
  readonly element: HTMLElement
  /** Where the pointer holds the row. */
  readonly offsetX: number
  readonly offsetY: number
  readonly list: Element | null
}

type RowPointerEvent = Pick<
  PointerEvent,
  'pointerType' | 'clientX' | 'clientY' | 'screenX' | 'screenY'
>

type RowCopy = {
  readonly element: HTMLElement
  readonly setRefused: (refused: boolean) => void
  readonly isClosed: () => boolean
  readonly close: () => void
  /** The window size it needs, once it has painted; until then nothing may be shown. */
  readonly painted: Promise<{ readonly width: number; readonly height: number }>
}

/** Room for the row's shadow and its count badge. */
const EDGE_ROOM_PX = 40
const REFUSED_OFFSET_X = 16
const REFUSED_OFFSET_Y = 18
/** A reorder drifts less than this, so it never opens a window; a row this far left of its list is leaving. */
const LIST_EXIT_DRIFT_PX = 40
const COUNT_BADGE_SELECTOR = '[data-worktree-sidebar-drag-count]'

function copyPageStyles(target: Document): Promise<unknown> {
  // Applies to everything added after it: the copy can never run code or load a frame.
  const policy = target.createElement('meta')
  policy.httpEquiv = 'Content-Security-Policy'
  policy.content = "script-src 'none'; frame-src 'none'; object-src 'none'; form-action 'none'"
  target.head.append(policy)
  for (const [from, to] of [
    [document.documentElement, target.documentElement],
    [document.body, target.body]
  ]) {
    for (const { name, value } of from.attributes) {
      if (!name.startsWith('on')) {
        to.setAttribute(name, value)
      }
    }
    to.style.setProperty('background', 'transparent', 'important')
  }
  target.body.style.overflow = 'hidden'
  const loading: Promise<unknown>[] = []
  for (const style of document.querySelectorAll<HTMLElement>('link[rel="stylesheet"], style')) {
    const copy = target.importNode(style, true)
    if (style instanceof HTMLLinkElement) {
      copy.setAttribute('href', style.href)
      loading.push(
        new Promise((resolve, reject) => {
          copy.addEventListener('load', resolve, { once: true })
          copy.addEventListener('error', reject, { once: true })
        })
      )
    }
    target.head.append(copy)
  }
  return Promise.all(loading)
}

/** Null when the copy can't be made: the drag goes on with the page's own row. */
function openRowCopy(preview: FloatingDragRowPreview): RowCopy | null {
  const copyWindow = window.open('about:blank', FLOATING_DRAG_ROW_FRAME_NAME)
  if (!copyWindow) {
    return null
  }
  try {
    return fillRowCopy(copyWindow, preview)
  } catch (error) {
    console.warn('[floating-row] could not copy the dragged row:', error)
    copyWindow.close()
    return null
  }
}

function fillRowCopy(copyWindow: Window, preview: FloatingDragRowPreview): RowCopy {
  const target = copyWindow.document
  const stylesLoaded = copyPageStyles(target)
  target.body.inert = true
  target.body.setAttribute('aria-hidden', 'true')

  const element = target.importNode(preview.element, true)
  for (const embedded of element.querySelectorAll('script, iframe, webview, object, embed')) {
    embedded.remove()
  }
  for (const named of element.querySelectorAll('[data-testid], [title], [name]')) {
    for (const attribute of ['data-testid', 'title', 'name']) {
      named.removeAttribute(attribute)
    }
  }
  const rowScale = preview.element.getBoundingClientRect().width / preview.element.offsetWidth
  Object.assign(element.style, {
    visibility: '',
    // A promoted layer keeps the scale it first painted at and blurs on another monitor.
    willChange: 'auto',
    transform: `translate(${EDGE_ROOM_PX}px, ${EDGE_ROOM_PX}px) scale(${rowScale})`
  })
  const pill = target.createElement('div')
  Object.assign(pill.style, {
    position: 'fixed',
    left: `${EDGE_ROOM_PX + preview.offsetX + REFUSED_OFFSET_X}px`,
    top: `${EDGE_ROOM_PX + preview.offsetY + REFUSED_OFFSET_Y}px`,
    whiteSpace: 'nowrap',
    visibility: 'hidden'
  })
  target.body.append(element, pill)
  const pillRoot = createRoot(pill)
  flushSync(() =>
    pillRoot.render(
      <WindowDropPill
        allowed={false}
        text={translate('window.dropHighlight.cannotDropHere', "Can't drop here")}
      />
    )
  )

  const paint = async (): Promise<{ width: number; height: number }> => {
    await stylesLoaded
    const row = element.getBoundingClientRect()
    const refused = pill.getBoundingClientRect()
    await target.fonts.ready
    await Promise.all(Array.from(element.querySelectorAll('img'), (image) => image.decode()))
    await new Promise((resolve) =>
      copyWindow.requestAnimationFrame(() => copyWindow.requestAnimationFrame(resolve))
    )
    return {
      width: Math.max(row.right, refused.right) + EDGE_ROOM_PX,
      height: Math.max(row.bottom, refused.bottom) + EDGE_ROOM_PX
    }
  }
  return {
    element,
    setRefused: (refused) => {
      element.style.visibility = refused ? 'hidden' : ''
      pill.style.visibility = refused ? '' : 'hidden'
    },
    isClosed: () => copyWindow.closed,
    close: () => {
      pillRoot.unmount()
      copyWindow.close()
    },
    painted: paint()
  }
}

type DragSize = { readonly width: number; readonly height: number }

function overhang(
  event: RowPointerEvent,
  { offsetX, offsetY }: FloatingDragRowPreview,
  row: DragSize
): number {
  const left = event.clientX - offsetX
  const top = event.clientY - offsetY
  return Math.max(
    -left,
    -top,
    left + row.width - window.innerWidth,
    top + row.height - window.innerHeight
  )
}

const isInside = (event: RowPointerEvent, rect: DOMRect): boolean =>
  event.clientX >= rect.left &&
  event.clientX < rect.right &&
  event.clientY >= rect.top &&
  event.clientY < rect.bottom

export type FloatingDragRow = {
  update: (event: RowPointerEvent, preview: FloatingDragRowPreview) => void
  clear: () => void
}

/** Carries the dragged row past this window's edge; until its copy is ready the page's own row stays. */
export function createFloatingDragRow(): FloatingDragRow {
  let drag: {
    preview: FloatingDragRowPreview
    event: RowPointerEvent
    /** Measured once: reading layout on every move would slow an ordinary reorder. */
    readonly listRect: DOMRect | undefined
    readonly rowSize: DragSize
    opened: boolean
    copy: RowCopy | null
    copySize: DragSize | null
    /** 'asked': main was told to show it; 'shown': main has, so the page's own row is hidden. */
    phase: 'hidden' | 'asked' | 'shown'
    stopEvents: (() => void) | null
  } | null = null

  const place = (): void => {
    const api = window.api?.ownership?.floatingRow
    if (!drag?.copy || !drag.copySize || !api) {
      return
    }
    const { copy, copySize, event, preview, rowSize } = drag
    if (copy.isClosed()) {
      preview.element.style.visibility = ''
      drag.copySize = null
      return
    }
    const badge = preview.element.querySelector<HTMLElement>(COUNT_BADGE_SELECTOR)
    const copiedBadge = copy.element.querySelector<HTMLElement>(COUNT_BADGE_SELECTOR)
    if (badge && copiedBadge) {
      copiedBadge.style.display = badge.style.display
    }
    if (overhang(event, preview, rowSize) <= 0) {
      if (drag.phase !== 'hidden') {
        drag.phase = 'hidden'
        preview.element.style.visibility = ''
        const current = drag
        // The page's row has to be on screen again before the copy leaves.
        window.requestAnimationFrame(() =>
          window.requestAnimationFrame(() => {
            if (drag === current && current.phase === 'hidden') {
              api.send({ type: 'hide' })
            }
          })
        )
      }
      return
    }
    if (drag.phase === 'hidden') {
      drag.phase = 'asked'
    }
    api.send({
      type: 'place',
      pointer: { x: event.screenX, y: event.screenY },
      grabX: EDGE_ROOM_PX + preview.offsetX,
      grabY: EDGE_ROOM_PX + preview.offsetY,
      ...copySize
    })
  }

  const open = (): void => {
    const api = window.api?.ownership?.floatingRow
    const current = drag
    if (!current || !api) {
      return
    }
    current.opened = true
    current.stopEvents = api.onEvent((message) => {
      if (drag !== current) {
        return
      }
      if (message.type === 'ping') {
        api.send({ type: 'alive' })
      } else if (message.type === 'refused') {
        current.copy?.setRefused(message.refused)
      } else if (current.phase === 'asked') {
        current.phase = 'shown'
        window.requestAnimationFrame(() => {
          if (drag === current && current.phase === 'shown') {
            current.preview.element.style.visibility = 'hidden'
          }
        })
      }
    })
    current.copy = openRowCopy(current.preview)
    current.copy?.painted.then(
      (size) => {
        if (drag === current) {
          current.copySize = size
          place()
        }
      },
      () => current.copy?.close()
    )
  }

  return {
    update: (event, preview) => {
      if (event.pointerType === 'touch' || !window.api?.ownership?.floatingRow) {
        return
      }
      if (drag) {
        drag.event = event
        drag.preview = preview
      } else {
        drag = {
          event,
          preview,
          listRect: preview.list?.getBoundingClientRect(),
          rowSize: {
            width: preview.element.offsetWidth,
            height: preview.element.offsetHeight
          },
          opened: false,
          copy: null,
          copySize: null,
          phase: 'hidden',
          stopEvents: null
        }
      }
      if (drag.opened) {
        place()
      } else if (
        !drag.listRect ||
        !isInside(event, drag.listRect) ||
        drag.listRect.left - (event.clientX - preview.offsetX) > LIST_EXIT_DRIFT_PX
      ) {
        open()
      }
    },
    clear: () => {
      const ended = drag
      drag = null
      if (ended) {
        ended.stopEvents?.()
        ended.copy?.close()
        ended.preview.element.style.visibility = ''
      }
    }
  }
}
