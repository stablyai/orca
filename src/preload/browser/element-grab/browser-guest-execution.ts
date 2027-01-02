import type { WebFrame } from 'electron'
import {
  GRAB_EXECUTION_REQUEST,
  GRAB_EXECUTION_REPORT,
  type GrabExecutionRequest,
  type GrabExecutionResult,
  type GrabOverlayAction
} from '#shared/browser/element-grab/grab-execution-protocol'
import {
  createBrowserGuestPickerAuthority,
  type BrowserGuestPickerAuthority
} from './browser-guest-picker-authority'
import { waitForGuestPaint } from './browser-guest-paint'

type ExecuteRequest = Extract<GrabExecutionRequest, { kind: 'execute' }>
type Control = (action: string, value?: unknown) => unknown
type Overlay = { id: string; control: Control; host: Element | null }
type ArmedOverlay = Awaited<ReturnType<BrowserGuestPickerAuthority['observeArm']>>
type HeldPick = { id: string; control: Control; overlayId: string | null; element: Element | null }

const asControl = (value: unknown): Control | null =>
  typeof value === 'function' ? (action, argument) => value(action, argument) : null

const isCancelledPick = (value: unknown): boolean =>
  typeof value === 'object' &&
  value !== null &&
  '__orcaCancelled' in value &&
  value.__orcaCancelled === true &&
  !('__orcaPreserveOverlay' in value && value.__orcaPreserveOverlay === true)

/**
 * Captured functions stay private to this document's preload, never in a page bridge or IPC payload.
 * Where the DOM is available, the picked element and the overlay's removal are judged through this
 * isolated world's own references, so page code cannot decide either.
 */
export function installBrowserGuestExecution(
  port: {
    on: (channel: string, listener: (payload: GrabExecutionRequest) => void) => void
    send: (channel: string, payload: unknown) => void
  },
  frame: Pick<WebFrame, 'executeJavaScript' | 'executeJavaScriptInIsolatedWorld'>,
  retireNativePolicy: () => void = () => {},
  authority: BrowserGuestPickerAuthority | null = createBrowserGuestPickerAuthority()
): void {
  const documentId = Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-')
  const occupied = new Set<string>()
  const completed = new Map<string, { id: string; result: GrabExecutionResult }>()
  let overlay: Overlay | null = null
  // The authority hit-tests around the live picker only, never an arm that was rejected.
  const setOverlay = (next: Overlay | null): void => {
    overlay = next
    authority?.adopt(next?.host ?? null)
  }
  let pendingOverlay: string | null = null
  let retiredOverlay: string | null = null
  // Hosts this preload tore down; a clean verdict needs every one of them really detached.
  const retiredHosts = new Set<Element>()
  const picks: Partial<Record<'held' | 'hover', HeldPick>> = {}
  let capture: { id: string; restore: () => void } | null = null
  const restore = (id: string): void => {
    if (capture?.id === id) {
      const saved = capture
      capture = null
      saved.restore()
    }
  }
  const tearDown = (owned: Overlay): boolean => {
    retireNativePolicy()
    if (owned.host) {
      retiredHosts.add(owned.host)
    }
    return owned.control('teardown') === true
  }
  // Hosts stay watched and are removed through this world, even when the page-side teardown throws.
  const retireHosts = (owned: Overlay | null, hosts: readonly Element[]): void => {
    for (const host of hosts) {
      retiredHosts.add(host)
    }
    try {
      if (owned) {
        tearDown(owned)
      }
    } catch {}
    authority?.discard(hosts)
  }
  const ownedHostsRemoved = (): boolean => {
    if (!authority) {
      return true
    }
    for (const host of retiredHosts) {
      if (!authority.hostRemoved(host)) {
        return false
      }
      retiredHosts.delete(host)
    }
    // Also covers a host no arm could attribute to itself (moved, or never observed).
    return authority.noOverlayHost()
  }
  const execute = (request: ExecuteRequest) =>
    request.worldId === 0
      ? frame.executeJavaScript(request.code)
      : frame.executeJavaScriptInIsolatedWorld(request.worldId, [{ code: request.code }])
  const tearDownLiveOverlay = (): boolean => {
    retireNativePolicy()
    if (!overlay) {
      return true
    }
    const removed = tearDown(overlay)
    setOverlay(null)
    return removed
  }
  const answerUnarmed = ({ action }: GrabOverlayAction): unknown => {
    if (action === 'awaitClick') {
      throw new Error('Grab not armed')
    }
    return action === 'extractHover' || action === 'navigateDom' ? null : true
  }
  const actOnOverlay = (target: Overlay, request: GrabOverlayAction): unknown => {
    if (request.action === 'navigateDom') {
      authority?.navigate(request.argument, target.host)
    }
    return target.control(request.action, 'argument' in request ? request.argument : undefined)
  }
  /** False when the overlay was retired while it armed, or left no host this preload can watch. */
  const acceptArm = (id: string, armed: ArmedOverlay): boolean => {
    const control = armed.ok ? asControl(armed.value) : null
    const host = armed.ok ? armed.host : null
    if (!control || retiredOverlay === id || (authority && !host)) {
      // A failed arm keeps every host it added under this preload's watch, so a later clean
      // stays negative until each one is verifiably detached, whatever its teardown claims.
      retireHosts(control ? { id, control, host } : null, armed.added)
      if (!control) {
        throw new Error('Missing overlay control')
      }
      return false
    }
    // The replacement is live first: a throwing teardown of the old picker must not lose its control.
    const previous = overlay
    setOverlay({ id, control, host })
    if (previous) {
      retireHosts(previous, previous.host ? [previous.host] : [])
    }
    return true
  }
  port.on(GRAB_EXECUTION_REQUEST, (request) => {
    if (request.kind === 'hello') {
      const cached = [...completed.values()].find((item) => item.id === request.id)
      port.send(
        GRAB_EXECUTION_REPORT,
        cached
          ? { id: request.id, documentId, result: cached.result }
          : { id: request.id, documentId, ready: true }
      )
      return
    }
    if (request.documentId !== documentId) {
      return
    }
    if (request.kind === 'restoreCapture') {
      restore(request.captureId)
      return
    }
    if (request.kind === 'retire') {
      if (pendingOverlay === request.overlayId) {
        retiredOverlay = request.overlayId
      }
      if (overlay?.id === request.overlayId) {
        const retired = overlay
        setOverlay(null)
        retireHosts(retired, retired.host ? [retired.host] : [])
      }
      return
    }
    const answer = (result: GrabExecutionResult): void => {
      completed.set(request.lane, { id: request.id, result })
      port.send(GRAB_EXECUTION_REPORT, { id: request.id, documentId, result })
    }
    if (Date.now() > request.expiresAt || occupied.has(request.lane)) {
      answer({ ok: false })
      return
    }
    occupied.add(request.lane)
    if (request.overlayControl) {
      pendingOverlay = request.id
    }
    void (async () => {
      const selectedOverlay = overlay
      try {
        let value: unknown
        if (request.clean) {
          const removed = tearDownLiveOverlay()
          const painted = await waitForGuestPaint()
          // Positive only when the owned overlay is verifiably gone from this document.
          value = removed && ownedHostsRemoved() && painted
        } else if (request.pick) {
          value = await runPickOperation(request)
          if (value === undefined) {
            return
          }
        } else if (request.overlayAction) {
          value = selectedOverlay
            ? await actOnOverlay(selectedOverlay, request.overlayAction)
            : answerUnarmed(request.overlayAction)
        } else if (request.overlayControl) {
          const armed: ArmedOverlay = authority
            ? await authority.observeArm(() => execute(request))
            : { ok: true, value: await execute(request), host: null, added: [] }
          value = acceptArm(request.id, armed)
        } else {
          value = await execute(request)
        }
        if (request.capturePick && typeof value === 'function') {
          value = capturePick(request.id, request.capturePick, asControl(value), selectedOverlay)
        }
        if (request.capturePick && isCancelledPick(value) && overlay === selectedOverlay) {
          retireNativePolicy()
        }
        answer({ ok: true, value })
      } catch {
        answer({ ok: false })
      } finally {
        occupied.delete(request.lane)
        if (pendingOverlay === request.id) {
          pendingOverlay = null
        }
        if (retiredOverlay === request.id) {
          retiredOverlay = null
        }
      }
    })()

    function capturePick(
      requestId: string,
      kind: 'held' | 'hover',
      control: Control | null,
      owner: Overlay | null
    ): unknown {
      const result = control?.('payload')
      if (!control || !result || typeof result !== 'object' || !('payload' in result)) {
        throw new Error('Missing selection payload')
      }
      const source = result.payload
      if (
        !source ||
        typeof source !== 'object' ||
        !('page' in source) ||
        !source.page ||
        typeof source.page !== 'object'
      ) {
        throw new Error('Invalid selection payload')
      }
      const marker =
        'capturedAt' in source.page && typeof source.page.capturedAt === 'string'
          ? source.page.capturedAt
          : ''
      const id = `${documentId}-${requestId}`
      // The element is the one under the trusted pointer, never the page world's claim.
      const element = authority
        ? authority.resolvePick(owner?.host ?? null, kind, marker, id)
        : null
      const described =
        'target' in source && source.target && typeof source.target === 'object'
          ? { ...source.target }
          : {}
      const target = element && authority ? authority.trustedTarget(element, described) : null
      if (authority && !target) {
        return kind === 'held' ? { __orcaCancelled: true } : null
      }
      picks[kind] = { id, control, overlayId: owner?.id ?? null, element }
      const payload = {
        ...source,
        ...(target ? { target } : {}),
        page: { ...source.page, selectionId: id }
      }
      return 'contextMenu' in result && result.contextMenu === true
        ? { __orcaContextMenu: true, payload }
        : 'additive' in result && result.additive === true
          ? { __orcaAdditive: true, payload }
          : payload
    }

    /** Undefined when this function already answered. */
    async function runPickOperation(pickRequest: ExecuteRequest): Promise<unknown> {
      const operation = pickRequest.pick
      const pick = Object.values(picks).find((item) => item?.id === operation?.selectionId)
      if (!operation || !pick) {
        return false
      }
      if (
        operation.operation !== 'present' &&
        (!pick.overlayId || pick.overlayId !== overlay?.id)
      ) {
        return false
      }
      const { element, id: pickId } = pick
      if (operation.operation === 'present' || operation.operation === 'snapshot') {
        return element && authority
          ? authority[operation.operation](element, pickId)
          : pick.control(operation.operation)
      }
      if (capture || !operation.captureId) {
        answer({ ok: false })
        return undefined
      }
      const id = operation.captureId
      const hidden = pick.control('hide', id)
      const snapshot = element && authority ? authority.snapshot(element, pickId) : hidden
      if (!hidden || !snapshot) {
        if (hidden) {
          pick.control('restore', id)
        }
        return false
      }
      capture = { id, restore: () => pick.control('restore', id) }
      // These timers belong to the isolated preload, not the page's replaceable globals.
      const painted = await waitForGuestPaint()
      if (!painted || capture?.id !== id || Date.now() > pickRequest.expiresAt) {
        restore(id)
        answer({ ok: false })
        return undefined
      }
      return snapshot
    }
  })
}
