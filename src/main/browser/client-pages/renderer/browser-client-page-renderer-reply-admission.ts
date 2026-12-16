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

export function hasLiveRendererBridge<State>(
  renderers: ReadonlyMap<number, State>,
  isCurrent: (state: State) => boolean,
  rendererWebContentsId?: number
): boolean {
  if (rendererWebContentsId !== undefined) {
    const state = renderers.get(rendererWebContentsId)
    return state !== undefined && isCurrent(state)
  }
  for (const state of renderers.values()) {
    if (isCurrent(state)) {
      return true
    }
  }
  return false
}

export const findRendererStateByEndpoint = <
  State extends { endpoint: BrowserClientPageRendererEndpoint }
>(
  renderers: ReadonlyMap<number, State>,
  endpoint: BrowserClientPageRendererEndpoint
): State | undefined => [...renderers.values()].find((s) => s.endpoint === endpoint)

export function selectLiveRendererBridge<State extends { bridge: Bridge | null }, Bridge>(
  renderers: ReadonlyMap<number, State>,
  primaryRendererId: number | null,
  isCurrent: (state: State) => boolean,
  rendererWebContentsId?: number
): Bridge {
  if (rendererWebContentsId !== undefined) {
    const state = renderers.get(rendererWebContentsId)
    if (!state?.bridge || !isCurrent(state)) {
      throw new Error('browser_client_page_renderer_unavailable')
    }
    return state.bridge
  }
  const primary = primaryRendererId !== null ? renderers.get(primaryRendererId) : undefined
  if (primary?.bridge && isCurrent(primary)) {
    return primary.bridge
  }
  for (const state of renderers.values()) {
    if (state.bridge && isCurrent(state)) {
      return state.bridge
    }
  }
  throw new Error('browser_client_page_renderer_unavailable')
}
