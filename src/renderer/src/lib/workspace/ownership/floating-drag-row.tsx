import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { WindowDropPill } from '@/app-shell/chrome/WindowDropHighlightOverlay'
import { translate } from '@/i18n/i18n'
import {
  sidebarDragPreviewGrab,
  type SidebarDragPreview
} from '@/components/sidebar/worktree-list/drag/worktree-sidebar-pointer-drag-dom'
import {
  floatingDragRowFrameName,
  type FloatingRowOutcome
} from '../../../../../shared/window-ownership/floating-drag-row-contract'
import type { DropPointerEvent, WindowDrop } from './window-drop-answer'
import type { WindowOwnershipApi } from '../../../../../preload/api/window-ui/ownership-api'

type RowCopy = {
  readonly element: HTMLElement
  readonly setOutcome: (outcome: FloatingRowOutcome) => void
  readonly isClosed: () => boolean
  readonly close: () => void
  /** The window size it needs, once it has painted; until then nothing may be shown. */
  readonly painted: Promise<{ readonly width: number; readonly height: number }>
}

/** Room for the row's shadow and its count badge. */
const EDGE_ROOM_PX = 40
/** Still readable on dark, where lower values lost the name. */
const RETURNS_OPACITY = '0.6'
const REFUSED_OFFSET_X = 16
const REFUSED_OFFSET_Y = 18
/** A reorder drifts less than this, so it never opens a window; a row this far left of its list is leaving. */
const LIST_EXIT_DRIFT_PX = 40
/** Time for the copy to paint before the row is cut off. */
const EDGE_LEAD_PX = 40
/** How far the count badge sticks out above the row. */
const BADGE_RISE_PX = 6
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
function openRowCopy(lifted: SidebarDragPreview, drag: number): RowCopy | null {
  const copyWindow = window.open('about:blank', floatingDragRowFrameName(drag))
  if (!copyWindow) {
    return null
  }
  try {
    return fillRowCopy(copyWindow, lifted)
  } catch (error) {
    console.warn('[floating-row] could not copy the dragged row:', error)
    copyWindow.close()
    return null
  }
}

function fillRowCopy(copyWindow: Window, lifted: SidebarDragPreview): RowCopy {
  const target = copyWindow.document
  const stylesLoaded = copyPageStyles(target)
  target.body.inert = true
  target.body.setAttribute('aria-hidden', 'true')

  const element = target.importNode(lifted.preview, true)
  for (const embedded of element.querySelectorAll('script, iframe, webview, object, embed')) {
    embedded.remove()
  }
  for (const named of element.querySelectorAll('[data-testid], [title], [name]')) {
    for (const attribute of ['data-testid', 'title', 'name']) {
      named.removeAttribute(attribute)
    }
  }
  Object.assign(element.style, {
    position: 'fixed',
    left: '0',
    top: '0',
    width: `${lifted.width}px`,
    height: `${lifted.height}px`,
    visibility: '',
    // A promoted layer keeps the scale it first painted at and blurs on another monitor.
    willChange: 'auto',
    transform: `translate(${EDGE_ROOM_PX}px, ${EDGE_ROOM_PX}px) scale(${lifted.scale})`
  })
  const pill = target.createElement('div')
  Object.assign(pill.style, {
    position: 'fixed',
    left: `${EDGE_ROOM_PX + lifted.offsetX + REFUSED_OFFSET_X}px`,
    top: `${EDGE_ROOM_PX + lifted.offsetY + REFUSED_OFFSET_Y}px`,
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
    await target.fonts.ready
    await Promise.all(Array.from(element.querySelectorAll('img'), (image) => image.decode()))
    await new Promise((resolve) =>
      copyWindow.requestAnimationFrame(() => copyWindow.requestAnimationFrame(resolve))
    )
    const row = element.getBoundingClientRect()
    const refused = pill.getBoundingClientRect()
    return {
      width: Math.max(row.right, refused.right) + EDGE_ROOM_PX,
      height: Math.max(row.bottom, refused.bottom) + EDGE_ROOM_PX
    }
  }
  return {
    element,
    setOutcome: (outcome) => {
      const refused = outcome === 'refused'
      element.style.opacity = outcome === 'returns' ? RETURNS_OPACITY : ''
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

/** For a drag without a list: its row nears the window's edge, or passes the top, where tabs start. */
export function reachesWindowEdge(
  { clientX, clientY }: Pick<DropPointerEvent, 'clientX' | 'clientY'>,
  { offsetX, offsetY, left: startLeft, width, height }: SidebarDragPreview,
  viewport: { readonly width: number; readonly height: number }
): boolean {
  const left = clientX - offsetX
  const top = clientY - offsetY
  return (
    left < Math.min(EDGE_LEAD_PX, startLeft) ||
    top < 0 ||
    left + width > Math.max(viewport.width - EDGE_LEAD_PX, startLeft + width) ||
    top + height > viewport.height - EDGE_LEAD_PX
  )
}

/** Uses only what the drag already measured: this runs on every move of an ordinary reorder. */
export function isLeavingList(event: DropPointerEvent, lifted: SidebarDragPreview): boolean {
  const { clientX: x, clientY: y } = event
  const { listRect } = lifted
  if (!listRect) {
    return reachesWindowEdge(event, lifted, { width: innerWidth, height: innerHeight })
  }
  const { left, right, top, bottom } = listRect
  return (
    x < left ||
    x >= right ||
    y < top ||
    y >= bottom ||
    left - (x - lifted.offsetX) > LIST_EXIT_DRIFT_PX
  )
}

export type FloatingDragRow = {
  move: (event: DropPointerEvent) => void
  nestingChanged: () => void
  /** With a drop, the row waits where it was let go until that is answered. */
  close: (drop?: WindowDrop) => void
}

/**
 * Which of the two rows is on screen:
 * - painting: the page's; the window is still being filled
 * - local: the page's; the window is hidden
 * - asked: the page's; main has been told to show the window
 * - floating: the window's
 * - returning: both, at the same spot, until the page's row has surely painted
 * - lost: the page's, for the rest of this drag
 */
type Stage = 'painting' | 'local' | 'asked' | 'floating' | 'returning' | 'lost'

let lastDrag = 0

/** Carries the dragged row past this window's edge, for the rest of one drag. */
export function openFloatingDragRow(
  first: DropPointerEvent,
  lifted: SidebarDragPreview,
  api: NonNullable<WindowOwnershipApi['floatingRow']>
): FloatingDragRow {
  const drag = ++lastDrag
  const pageRow = lifted.preview
  const badge = pageRow.querySelector<HTMLElement>(COUNT_BADGE_SELECTOR)
  let stage: Stage = 'painting'
  let event = first
  let size = { width: 0, height: 0 }
  let grab = sidebarDragPreviewGrab(lifted)
  let frame = 0
  let released = false

  const enter = (next: Stage): void => {
    window.cancelAnimationFrame(frame)
    stage = next
  }
  const showPageRow = (shown: boolean): void => {
    pageRow.style.visibility = shown ? '' : 'hidden'
  }
  const afterFrames = (count: number, action: () => void): void => {
    frame = window.requestAnimationFrame(() =>
      count > 1 ? afterFrames(count - 1, action) : action()
    )
  }
  const lose = (): void => {
    enter('lost')
    showPageRow(true)
  }
  const goBack = (): void => {
    enter('returning')
    showPageRow(true)
    afterFrames(2, () => {
      enter('local')
      api.send({ type: 'hide', drag })
    })
  }
  const crossesEdge = (): boolean => {
    const left = event.clientX - grab.offsetX
    const top = event.clientY - grab.offsetY
    const rise = badge && badge.style.display !== 'none' ? BADGE_RISE_PX : 0
    return (
      left < 0 ||
      top - rise * lifted.scale < 0 ||
      left + lifted.width * lifted.scale > window.innerWidth ||
      top + lifted.height * lifted.scale > window.innerHeight
    )
  }

  const stopEvents = api.onEvent((message) => {
    if (message.drag !== drag) {
      return
    }
    if (message.type === 'ping') {
      api.send({ type: 'alive', drag })
    } else if (message.type === 'outcome') {
      if (!released) {
        copy?.setOutcome(message.outcome)
      }
    } else if (message.type === 'closed') {
      lose()
    } else if (stage === 'asked') {
      if (crossesEdge()) {
        enter('floating')
        afterFrames(1, () => showPageRow(false))
      } else {
        goBack()
      }
    }
  })
  const copy = openRowCopy(lifted, drag)
  const copiedBadge = copy?.element.querySelector<HTMLElement>(COUNT_BADGE_SELECTOR)

  const follow = (): void => {
    if (stage === 'painting' || stage === 'lost') {
      return
    }
    if (!copy || copy.isClosed()) {
      lose()
      return
    }
    grab = sidebarDragPreviewGrab(lifted)
    if (badge && copiedBadge) {
      copiedBadge.style.display = badge.style.display
    }
    const crossing = crossesEdge()
    if (stage === 'local') {
      if (!crossing) {
        return
      }
      enter('asked')
    } else if (stage === 'floating' && !crossing) {
      goBack()
    } else if (stage === 'returning' && crossing) {
      // The window never left the screen, so main has nothing to confirm.
      enter('floating')
      showPageRow(false)
    }
    api.send({
      type: 'place',
      drag,
      pointer: { x: event.screenX, y: event.screenY },
      grabX: EDGE_ROOM_PX + grab.offsetX,
      grabY: EDGE_ROOM_PX + grab.offsetY,
      ...size,
      released
    })
  }

  if (copy) {
    copy.painted.then(
      (paintedSize) => {
        if (stage === 'painting') {
          size = paintedSize
          enter('local')
          follow()
        }
      },
      () => {
        lose()
        copy.close()
      }
    )
  } else {
    lose()
  }

  const close = (): void => {
    stopEvents()
    lose()
    copy?.close()
  }

  return {
    move: (next) => {
      event = next
      follow()
    },
    nestingChanged: () => {
      if (sidebarDragPreviewGrab(lifted) !== grab) {
        follow()
      }
    },
    close: (drop) => {
      if (drop) {
        released = true
        event = drop.releasedAt
        follow()
        // Main clears a refusal on every release, so only a move that goes ahead may show the row.
        void drop.sent.then(() => copy?.setOutcome('moves'))
        void drop.settled.then(close)
      } else {
        close()
      }
    }
  }
}
