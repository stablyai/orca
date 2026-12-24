import type { WebContents } from 'electron'
import type { BotOpenRequest } from '../../../shared/window-ownership/bot-open-request'
import { createPdfPageOpenAuthority, isOwnerDocumentNavigation } from './pdf-page-open-authority'

const PENDING_BOT_OPEN_TTL_MS = 30_000

const readyWebContentsIds = new Set<number>()
const trackedContents = new WeakSet<WebContents>()
export const pdfAuthority = createPdfPageOpenAuthority()
const pendingByWebContentsId = new Map<
  number,
  {
    readonly request: BotOpenRequest
    readonly until: number
    ignoreNextStart: boolean
    buffer: ReturnType<typeof pdfAuthority.buffer>
    timer: ReturnType<typeof setTimeout>
  }
>()

function clearPending(id: number): void {
  const entry = pendingByWebContentsId.get(id)
  if (entry) {
    clearTimeout(entry.timer)
    entry.buffer?.dispose()
    pendingByWebContentsId.delete(id)
  }
}

function trackWebContentsDisposal(contents: WebContents): void {
  const id = contents.id
  if (trackedContents.has(contents)) {
    return
  }
  trackedContents.add(contents)
  const onRendererGone = (): void => {
    readyWebContentsIds.delete(id)
    const handle = pendingByWebContentsId.get(id)?.request.pdfPageHandle
    if (handle) {
      pdfAuthority.invalidateOwner(handle)
    }
  }
  contents.once('destroyed', () => {
    onRendererGone()
    clearPending(id)
  })
  contents.on('render-process-gone', onRendererGone)
  contents.on('did-start-navigation', (event, _url, inPlace, mainFrame) => {
    const pending = pendingByWebContentsId.get(id)
    if (!pending?.request.pdfPageHandle || !isOwnerDocumentNavigation(event, inPlace, mainFrame)) {
      return
    }
    if (pending.ignoreNextStart) {
      pending.ignoreNextStart = false
      return
    }
    pdfAuthority.invalidateOwner(pending.request.pdfPageHandle)
  })
}

export function setPendingBotOpen(
  contents: WebContents,
  request: BotOpenRequest,
  ignoreNextStart: boolean
): void {
  trackWebContentsDisposal(contents)
  const previous = pendingByWebContentsId.get(contents.id)?.request.pdfPageHandle
  if (previous && previous !== request.pdfPageHandle) {
    pdfAuthority.retire(previous)
  }
  clearPending(contents.id)
  const timer = setTimeout(() => {
    const entry = pendingByWebContentsId.get(contents.id)
    if (entry?.timer === timer) {
      if (entry.request.pdfPageHandle) {
        pdfAuthority.retire(entry.request.pdfPageHandle)
      }
      clearPending(contents.id)
    }
  }, PENDING_BOT_OPEN_TTL_MS)
  pendingByWebContentsId.set(contents.id, {
    request,
    until: Date.now() + PENDING_BOT_OPEN_TTL_MS,
    ignoreNextStart,
    timer,
    buffer: request.pdfPageHandle ? pdfAuthority.buffer(request.pdfPageHandle) : null
  })
}

export function bindPdfPageHandle(handle: string, owner: WebContents): boolean {
  return pdfAuthority.bind(handle, owner, (revoked) => {
    if (!owner.isDestroyed()) {
      try {
        owner.send('ownership:pdfPageOpenRevoked', revoked)
      } catch {
        // The owner may be closing.
      }
    }
  })
}

export function stampSourceTurn(request: BotOpenRequest, owner: WebContents): BotOpenRequest {
  const turn = request.pdfPageHandle && pdfAuthority.sourceTurn(request.pdfPageHandle, owner)
  return turn ? { ...request, pdfPageSourceTurn: turn } : request
}

/** Consume any buffered bot-open request for this window and mark it ready for live pushes. */
export function consumePendingBotOpen(sender: WebContents): BotOpenRequest | null {
  trackWebContentsDisposal(sender)
  readyWebContentsIds.add(sender.id)
  const entry = pendingByWebContentsId.get(sender.id)
  if (!entry || Date.now() > entry.until) {
    if (entry?.request.pdfPageHandle) {
      pdfAuthority.retire(entry.request.pdfPageHandle)
    }
    clearPending(sender.id)
    return null
  }
  if (entry.request.pdfPageHandle && !bindPdfPageHandle(entry.request.pdfPageHandle, sender)) {
    const allowFile =
      entry.buffer?.delivery.state === 'fallback' && entry.request.target.kind === 'file'
    clearPending(sender.id)
    if (!allowFile || entry.request.target.kind !== 'file') {
      return null
    }
    const target = { ...entry.request.target }
    delete target.pdfPage
    const fallback = { ...entry.request, target }
    delete fallback.pdfPageHandle
    delete fallback.pdfPageSourceTurn
    return fallback
  }
  const result = stampSourceTurn(entry.request, sender)
  clearPending(sender.id)
  return result
}

/** Reset pending/ready tracking when the IPC handler is disposed (tests/shutdown). */
export function resetBotOpenRoutingState(): void {
  pdfAuthority.reset()
  readyWebContentsIds.clear()
  for (const id of pendingByWebContentsId.keys()) {
    clearPending(id)
  }
}

export function isReadyWebContents(id: number): boolean {
  return readyWebContentsIds.has(id)
}

export function clearPendingForDelivery(id: number, handle: string | undefined): void {
  const previous = pendingByWebContentsId.get(id)?.request.pdfPageHandle
  if (previous && previous !== handle) {
    pdfAuthority.retire(previous)
  }
  clearPending(id)
}
