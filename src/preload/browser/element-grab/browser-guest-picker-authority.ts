import {
  BROWSER_GRAB_HOVER_ATTRIBUTE,
  BROWSER_GRAB_SELECTED_ATTRIBUTE
} from '../../../shared/browser/annotations/browser-annotation-viewport-bridge'
import {
  createDomNavigationTracker,
  type BrowserDomNavDirection
} from '../../../shared/browser/element-grab/browser-dom-navigation'
import { guestFocusTakesTyping } from '../../../shared/browser/element-grab/browser-grab-native-keys'
import { BrowserPickerFrameDom } from '../../../shared/browser/element-grab/browser-picker-frame-dom'

const HOST_ID = '__orca-grab-host'

/** The page world's description of a picked element's target, as the overlay script built it. */
export type PageTargetDescription = Record<string, unknown>

export type PickedSnapshot = {
  x: number
  y: number
  width: number
  height: number
  viewportWidth: number
}

/**
 * The isolated preload's own view of the picker, read through this world's unpatched DOM bindings.
 * Page scripts share the nodes but not these wrappers, so they cannot change which node is the
 * picked one, whether it is still attached, or whether the picker's overlay is really gone.
 */
/** `host` is the one overlay host the arm added; null when it added none or more than one. */
export type ArmObservation<T> =
  | { ok: true; value: T; host: Element | null; added: Element[] }
  | { ok: false; added: Element[] }

export type BrowserGuestPickerAuthority = {
  /** Every overlay host the arm added anywhere in the document is reported, also when the arm failed. */
  observeArm: <T>(run: () => Promise<T>) => Promise<ArmObservation<T>>
  /** The live picker's host, left out of trusted hit tests; set only once an arm is accepted. */
  adopt: (host: Element | null) => void
  hostRemoved: (host: Element | null) => boolean
  /** Detaches hosts a failed arm left behind, through this world's own bindings. */
  discard: (hosts: readonly Element[]) => void
  /** Positive proof for a clean: no picker host is attached anywhere in this document's light DOM. */
  noOverlayHost: () => boolean
  /**
   * A frozen pick is the node the trusted press hit, a hover read the node under the trusted pointer; either must
   * carry the marker the page world set on the element its payload describes.
   */
  resolvePick: (
    host: Element | null,
    kind: 'held' | 'hover',
    marker: string,
    pickId?: string
  ) => Element | null
  /** Walks the DOM hierarchy through this isolated world's bindings for IPC-driven keyboard navigation. */
  navigate: (direction: BrowserDomNavDirection, owned: Element | null) => Element | null
  present: (element: Element, pickId?: string) => boolean
  snapshot: (element: Element, pickId?: string) => PickedSnapshot | false
  /** The page world's target description with its tag and box taken from the trusted node; null if it is gone. */
  trustedTarget: (
    element: Element,
    described: PageTargetDescription
  ) => PageTargetDescription | null
}

const isPointerPosition = (event: Event): event is Event & { clientX: number; clientY: number } =>
  'clientX' in event &&
  typeof event.clientX === 'number' &&
  'clientY' in event &&
  typeof event.clientY === 'number'

export function createBrowserGuestPickerAuthority(
  isTrusted: (event: Event) => boolean = (event) => event.isTrusted
): BrowserGuestPickerAuthority | null {
  if (
    typeof window === 'undefined' ||
    typeof document === 'undefined' ||
    typeof MutationObserver === 'undefined'
  ) {
    return null
  }
  let pointer: { x: number; y: number } | null = null
  let host: Element | null = null
  // Resolved inside the trusted press itself, before any page listener or callback can move nodes.
  let pressed: Element | null = null
  const queuedAdditivePicks: Element[] = []
  const MAX_QUEUED_ADDITIVE_PICKS = 16
  // Per-pick owning document (at most one held + one hover slot) so cross-frame adoption fails closed.
  const pickDocuments = new Map<string, WeakRef<Document>>()
  const pickIdByKind: Partial<Record<'held' | 'hover', string>> = {}
  const recordPickDocument = (
    kind: 'held' | 'hover',
    pickId: string | undefined,
    element: Element | null
  ): Element | null => {
    if (element && pickId) {
      if (pickIdByKind[kind]) {
        pickDocuments.delete(pickIdByKind[kind])
      }
      pickIdByKind[kind] = pickId
      const owner = BrowserPickerFrameDom.ownerDocument(element)
      if (owner) {
        pickDocuments.set(pickId, new WeakRef(owner))
      }
    }
    return element
  }
  const recordPressed = (element: Element | null, additive: boolean): void => {
    pressed = element
    if (additive && element) {
      if (queuedAdditivePicks.length >= MAX_QUEUED_ADDITIVE_PICKS) {
        queuedAdditivePicks.shift()
      }
      queuedAdditivePicks.push(element)
    } else if (!additive) {
      queuedAdditivePicks.length = 0
    }
  }
  const nav = createDomNavigationTracker()
  const track = (event: Event): void => {
    if (!isTrusted(event) || !isPointerPosition(event)) {
      return
    }
    pointer = { x: event.clientX, y: event.clientY }
    if (event.type === 'pointermove' || event.type === 'mousemove') {
      nav.notePointerMove(event.clientX, event.clientY)
    }
    if (event.type === 'click' || event.type === 'contextmenu') {
      const additive =
        event.type === 'click' &&
        event instanceof MouseEvent &&
        (event.shiftKey || event.metaKey || event.ctrlKey)
      recordPressed((nav.isActive() ? nav.current() : null) ?? hitTest(host), additive)
    }
  }
  const trackKey = (event: Event): void => {
    if (!host || !host.isConnected || !isTrusted(event) || !(event instanceof KeyboardEvent)) {
      return
    }
    if (event.isComposing || event.keyCode === 229 || guestFocusTakesTyping()) {
      return
    }
    if (
      (event.key === 'ArrowUp' ||
        event.key === 'ArrowDown' ||
        event.key === 'ArrowLeft' ||
        event.key === 'ArrowRight') &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey
    ) {
      const direction: BrowserDomNavDirection =
        event.key === 'ArrowUp'
          ? 'up'
          : event.key === 'ArrowDown'
            ? 'down'
            : event.key === 'ArrowLeft'
              ? 'left'
              : 'right'
      const stepped = nav.step(direction, hitTest(host), pointer)
      if (stepped && pressed) {
        pressed = stepped
      }
      return
    }
    if (event.key === 'Enter' && !event.altKey) {
      const additive = event.shiftKey || event.metaKey || event.ctrlKey
      recordPressed((nav.isActive() ? nav.current() : null) ?? hitTest(host), additive)
    }
  }
  // Installed before page scripts, so these run ahead of any page capture listener.
  for (const type of [
    'pointermove',
    'mousemove',
    'pointerdown',
    'mousedown',
    'click',
    'contextmenu'
  ]) {
    window.addEventListener(type, track, { capture: true, passive: true })
  }
  window.addEventListener('keydown', trackKey, { capture: true, passive: true })
  function hitTest(overlayHost: Element | null): Element | null {
    if (!pointer) {
      return null
    }
    const style = overlayHost instanceof HTMLElement ? overlayHost.style : null
    const previous = style?.pointerEvents
    if (style) {
      style.pointerEvents = 'none'
    }
    try {
      return BrowserPickerFrameDom.hit(document, pointer.x, pointer.y)
    } finally {
      if (style && previous !== undefined) {
        style.pointerEvents = previous
      }
    }
  }
  function isOwned(element: Element, pickId?: string): boolean {
    const owner = BrowserPickerFrameDom.isConnected(element)
      ? BrowserPickerFrameDom.ownerDocument(element)
      : null
    if (!owner) {
      return false
    }
    if (
      pickId !== undefined &&
      pickDocuments.has(pickId) &&
      owner !== (pickDocuments.get(pickId)?.deref() ?? null)
    ) {
      return false
    }
    return BrowserPickerFrameDom.framesTo(owner, document) !== null
  }
  function snapshot(element: Element, pickId?: string): PickedSnapshot | false {
    const rect = isOwned(element, pickId) && BrowserPickerFrameDom.rect(element, document, 'edge')
    return rect
      ? {
          x: rect.x,
          y: rect.y,
          width: rect.width,
          height: rect.height,
          viewportWidth: window.innerWidth
        }
      : false
  }
  return {
    observeArm: async (run) => {
      const added: Element[] = []
      const collect = (records: MutationRecord[]): void => {
        for (const record of records) {
          for (const node of Array.from(record.addedNodes)) {
            if (node instanceof Element && node.id === HOST_ID && !added.includes(node)) {
              added.push(node)
            }
          }
        }
      }
      const observer = new MutationObserver(collect)
      observer.observe(document, { childList: true, subtree: true })
      try {
        const value = await run()
        collect(observer.takeRecords())
        const armed = added.length === 1 ? added[0] : null
        return { ok: true, value, host: armed, added }
      } catch {
        collect(observer.takeRecords())
        return { ok: false, added }
      } finally {
        observer.disconnect()
      }
    },
    adopt: (live) => {
      host = live
      nav.reset()
      queuedAdditivePicks.length = 0
      if (!live) {
        pressed = null
      }
    },
    hostRemoved: (owned) => !owned || !owned.isConnected,
    discard: (hosts) => {
      for (const owned of hosts) {
        if (owned.isConnected) {
          owned.remove()
        }
      }
    },
    noOverlayHost: () => document.querySelector(`[id="${HOST_ID}"]`) === null,
    resolvePick: (owned, kind, marker, pickId) => {
      if (!marker) {
        return null
      }
      if (kind === 'hover') {
        const element = (nav.isActive() ? nav.current() : null) ?? hitTest(owned)
        if (!element || element === owned) {
          return null
        }
        return element.getAttribute(BROWSER_GRAB_HOVER_ATTRIBUTE) === marker
          ? recordPickDocument(kind, pickId, element)
          : null
      }
      if (
        pressed &&
        pressed !== owned &&
        pressed.getAttribute(BROWSER_GRAB_SELECTED_ATTRIBUTE) === marker
      ) {
        const matchIndex = queuedAdditivePicks.indexOf(pressed)
        if (matchIndex !== -1) {
          queuedAdditivePicks.splice(matchIndex, 1)
        }
        return recordPickDocument(kind, pickId, pressed)
      }
      const queuedIndex = queuedAdditivePicks.findIndex(
        (candidate) =>
          candidate !== owned &&
          BrowserPickerFrameDom.isConnected(candidate) &&
          candidate.getAttribute(BROWSER_GRAB_SELECTED_ATTRIBUTE) === marker
      )
      if (queuedIndex !== -1) {
        return recordPickDocument(kind, pickId, queuedAdditivePicks.splice(queuedIndex, 1)[0])
      }
      return null
    },
    navigate: (direction, owned) => {
      const seed = pressed ?? hitTest(owned)
      const stepped = nav.step(direction, seed, pointer)
      if (stepped && pressed) {
        pressed = stepped
      }
      return stepped
    },
    present: isOwned,
    snapshot,
    trustedTarget: (element, described) => {
      const box = snapshot(element)
      return box
        ? {
            ...described,
            tagName: element.tagName.toLowerCase(),
            rectViewport: { x: box.x, y: box.y, width: box.width, height: box.height }
          }
        : null
    }
  }
}
