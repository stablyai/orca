import type {
  BrowserClientPageRendererReply as RendererReply,
  BrowserClientPageRendererRequest as RendererRequest
} from '../../../../shared/browser/client-hosting/browser-client-page-renderer-protocol'

export type BrowserClientPageRendererFrame = object

export type BrowserClientPageRendererEndpoint = {
  id: number
  mainFrame: BrowserClientPageRendererFrame
  isDestroyed(): boolean
  send(channel: string, payload: unknown): void
}

export type BrowserClientPageRendererReplyEvent = {
  sender: BrowserClientPageRendererEndpoint
  senderFrame: BrowserClientPageRendererFrame | null
}

export function readCurrentRendererFrame(
  endpoint: BrowserClientPageRendererEndpoint
): BrowserClientPageRendererFrame | null {
  try {
    if (endpoint.isDestroyed()) {
      return null
    }
    const frame = endpoint.mainFrame
    return frame && typeof frame === 'object' ? frame : null
  } catch {
    return null
  }
}

export function readRendererReplyRequestId(candidate: unknown): string | null {
  if (!candidate || typeof candidate !== 'object' || !('requestId' in candidate)) {
    return null
  }
  const requestId = candidate.requestId
  return typeof requestId === 'string' && requestId.length > 0 && requestId.length <= 256
    ? requestId
    : null
}

export function rendererReplyMatchesRequest(
  reply: RendererReply,
  request: RendererRequest
): boolean {
  const expectedType =
    request.type === 'mountPage' ? 'mounted' : request.type === 'retirePage' ? 'retired' : 'rekeyed'
  return Boolean(
    (reply.type === expectedType ||
      (reply.type === 'failed' && reply.operation === request.type)) &&
    reply.page.partition === request.page.partition &&
    reply.page.browserPageId === request.page.browserPageId &&
    reply.page.pageHostGeneration === request.page.pageHostGeneration &&
    (request.type !== 'rekeyPage' ||
      reply.type === 'failed' ||
      (reply.type === 'rekeyed' &&
        reply.nextPage.partition === request.nextPage.partition &&
        reply.nextPage.browserPageId === request.nextPage.browserPageId &&
        reply.nextPage.pageHostGeneration === request.nextPage.pageHostGeneration))
  )
}

export function rendererReplyFailure(reply: RendererReply, code: string): Error {
  return new Error(reply.type === 'failed' ? reply.errorCode : code)
}

export function clearPendingEntry<
  T extends {
    request: { requestId: string }
    timer: ReturnType<typeof setTimeout>
    signal: AbortSignal | null
    onAbort: (() => void) | null
  }
>(pendingMap: Map<string, T>, pending: T): void {
  if (pendingMap.get(pending.request.requestId) !== pending) {
    return
  }
  pendingMap.delete(pending.request.requestId)
  clearTimeout(pending.timer)
  if (pending.signal && pending.onAbort) {
    pending.signal.removeEventListener('abort', pending.onAbort)
  }
}

export const hasLiveRendererBridge = <State>(
  renderers: ReadonlyMap<number, State>,
  isCurrent: (state: State) => boolean,
  id?: number
): boolean =>
  id !== undefined
    ? renderers.has(id) && isCurrent(renderers.get(id)!)
    : [...renderers.values()].some(isCurrent)

export const findRendererStateByEndpoint = <
  State extends { endpoint: BrowserClientPageRendererEndpoint }
>(
  renderers: ReadonlyMap<number, State>,
  endpoint: BrowserClientPageRendererEndpoint
): State | undefined => [...renderers.values()].find((s) => s.endpoint === endpoint)

export function selectLiveRendererBridge<State extends { bridge: Bridge | null }, Bridge>(
  renderers: ReadonlyMap<number, State>,
  primaryId: number | null,
  isCurrent: (state: State) => boolean,
  id?: number
): Bridge {
  const live = (s: State | undefined) => (s?.bridge && isCurrent(s) ? s.bridge : undefined)
  const chosen =
    id !== undefined
      ? live(renderers.get(id))
      : ((primaryId !== null ? live(renderers.get(primaryId)) : undefined) ??
        [...renderers.values()].map(live).find(Boolean))
  if (!chosen) {
    throw new Error('browser_client_page_renderer_unavailable')
  }
  return chosen
}
