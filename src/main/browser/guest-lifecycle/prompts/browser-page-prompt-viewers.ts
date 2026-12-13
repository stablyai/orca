import type {
  BrowserPagePromptRequest,
  BrowserStreamedPagePromptKind
} from '../../../../shared/browser/prompts/browser-page-prompt'

type StreamedPagePromptRequest = BrowserPagePromptRequest<BrowserStreamedPagePromptKind>

/** A device streaming a server page; only a device shown a prompt may answer it. */
export type BrowserPagePromptViewer = {
  pairedDeviceId: string
  /** Teammates on a shared agent never receive or answer owner-only prompts like cookie imports. */
  ownerOnlyAllowed?: boolean
  show: (request: StreamedPagePromptRequest) => void
  close: (requestId: string) => void
}

const isOwnerOnlyPrompt = (kind: BrowserStreamedPagePromptKind): boolean => kind === 'cookie-import'
const canSeePrompt = (v: BrowserPagePromptViewer, k: BrowserStreamedPagePromptKind): boolean =>
  !isOwnerOnlyPrompt(k) || v.ownerOnlyAllowed !== false

const viewersByGuestId = new Map<number, Set<BrowserPagePromptViewer>>()
const openPrompts = new Map<
  string,
  { guestWebContentsId: number; request: StreamedPagePromptRequest }
>()

/** A server page has no window; the devices streaming it, if any, ask instead. */
export const browserPagePromptStreamTarget = (
  guestWebContentsId: number
): 'stream-viewers' | null => (viewersByGuestId.has(guestWebContentsId) ? 'stream-viewers' : null)

/** True when at least one owner-scope viewer streams this page. */
export const hasOwnerBrowserPagePromptViewer = (guestWebContentsId: number): boolean =>
  [...(viewersByGuestId.get(guestWebContentsId) ?? [])].some((v) => v.ownerOnlyAllowed !== false)

/** False when no eligible device streams the page, so nobody was asked. */
export function showStreamedBrowserPagePrompt(
  guestWebContentsId: number,
  request: StreamedPagePromptRequest
): boolean {
  const eligible = [...(viewersByGuestId.get(guestWebContentsId) ?? [])].filter((v) =>
    canSeePrompt(v, request.kind)
  )
  if (eligible.length === 0) {
    return false
  }
  openPrompts.set(request.requestId, { guestWebContentsId, request })
  eligible.forEach((viewer) => viewer.show(request))
  return true
}

/** Answered, timed out or gone: every viewer puts it away. */
export function closeStreamedBrowserPagePrompt(requestId: string): void {
  const prompt = openPrompts.get(requestId)
  if (!prompt) {
    return
  }
  openPrompts.delete(requestId)
  for (const viewer of viewersByGuestId.get(prompt.guestWebContentsId) ?? []) {
    if (canSeePrompt(viewer, prompt.request.kind)) {
      viewer.close(requestId)
    }
  }
}

export function mayAnswerStreamedBrowserPagePrompt(
  requestId: string,
  pairedDeviceId: string | undefined,
  options?: { isBotShare?: boolean }
): boolean {
  const prompt = openPrompts.get(requestId)
  if (
    !prompt ||
    !pairedDeviceId ||
    (options?.isBotShare && isOwnerOnlyPrompt(prompt.request.kind))
  ) {
    return false
  }
  return [...(viewersByGuestId.get(prompt.guestWebContentsId) ?? [])].some(
    (v) => v.pairedDeviceId === pairedDeviceId && canSeePrompt(v, prompt.request.kind)
  )
}

/** A joining viewer also sees the page's open prompts, so a reconnect picks them up before they time out. */
export function addBrowserPagePromptViewer(
  guestWebContentsId: number,
  viewer: BrowserPagePromptViewer
): () => void {
  let viewers = viewersByGuestId.get(guestWebContentsId)
  if (!viewers) {
    viewers = new Set()
    viewersByGuestId.set(guestWebContentsId, viewers)
  }
  viewers.add(viewer)
  for (const prompt of openPrompts.values()) {
    if (
      prompt.guestWebContentsId === guestWebContentsId &&
      canSeePrompt(viewer, prompt.request.kind)
    ) {
      viewer.show(prompt.request)
    }
  }
  return () => {
    viewers.delete(viewer)
    if (viewers.size === 0 && viewersByGuestId.get(guestWebContentsId) === viewers) {
      viewersByGuestId.delete(guestWebContentsId)
    }
  }
}

/** Answered, timed out or gone: the window showing the page puts its card away. */
export function closeWindowBrowserPagePrompt(
  renderer: Electron.WebContents | null,
  requestId: string
): void {
  try {
    if (renderer && !renderer.isDestroyed()) {
      renderer.send('browser:page-prompt-closed', { requestId })
    }
  } catch {
    // Renderer may be destroyed between the check and send.
  }
}
