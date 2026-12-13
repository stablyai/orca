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
  /** The client a desktop window renders this page for; only it sees what that window asks. */
  windowPagePrompts?: boolean
  show: (request: StreamedPagePromptRequest) => void
  close: (requestId: string) => void
}

const isOwnerOnlyPrompt = (kind: BrowserStreamedPagePromptKind): boolean => kind === 'cookie-import'
type OpenPrompt = {
  guestWebContentsId: number
  kind: BrowserStreamedPagePromptKind
  /** Built when first shown, so a prompt no viewer sees never reads its details. */
  request: () => StreamedPagePromptRequest
  /** Asked in a desktop window too: only the owner-scope client it renders the page for sees it. */
  windowPage: boolean
}
const canSeePrompt = (v: BrowserPagePromptViewer, prompt: OpenPrompt): boolean =>
  prompt.windowPage
    ? v.windowPagePrompts === true && v.ownerOnlyAllowed !== false
    : !isOwnerOnlyPrompt(prompt.kind) || v.ownerOnlyAllowed !== false

const viewersByGuestId = new Map<number, Set<BrowserPagePromptViewer>>()
const openPrompts = new Map<string, OpenPrompt>()

/** A server page has no window; the devices streaming it, if any, ask instead. */
export const browserPagePromptStreamTarget = (
  guestWebContentsId: number
): 'stream-viewers' | null => (viewersByGuestId.has(guestWebContentsId) ? 'stream-viewers' : null)

/** True when at least one owner-scope viewer streams this page. */
export const hasOwnerBrowserPagePromptViewer = (guestWebContentsId: number): boolean =>
  [...(viewersByGuestId.get(guestWebContentsId) ?? [])].some((v) => v.ownerOnlyAllowed !== false)

function openStreamedPrompt(requestId: string, prompt: OpenPrompt, record: boolean): boolean {
  const eligible = [...(viewersByGuestId.get(prompt.guestWebContentsId) ?? [])].filter((v) =>
    canSeePrompt(v, prompt)
  )
  if (record || eligible.length > 0) {
    openPrompts.set(requestId, prompt)
  }
  eligible.forEach((viewer) => viewer.show(prompt.request()))
  return eligible.length > 0
}

/** False when no eligible device streams the page, so nobody was asked. */
export function showStreamedBrowserPagePrompt(
  guestWebContentsId: number,
  request: StreamedPagePromptRequest
): boolean {
  const prompt = {
    guestWebContentsId,
    kind: request.kind,
    request: () => request,
    windowPage: false
  }
  return openStreamedPrompt(request.requestId, prompt, false)
}

/** A prompt a desktop window asks, held for the client the window renders the page for, which may
 *  start streaming after it opened. Never a teammate's or another viewer's. */
export function holdWindowBrowserPagePrompt(
  guestWebContentsId: number,
  requestId: string,
  kind: BrowserStreamedPagePromptKind,
  request: () => StreamedPagePromptRequest
): boolean {
  let built: StreamedPagePromptRequest | undefined
  const once = (): StreamedPagePromptRequest => (built ??= request())
  return openStreamedPrompt(
    requestId,
    { guestWebContentsId, kind, request: once, windowPage: true },
    true
  )
}

/** Answered, timed out or gone: every viewer puts it away. */
export function closeStreamedBrowserPagePrompt(requestId: string): void {
  const prompt = openPrompts.get(requestId)
  if (!prompt) {
    return
  }
  openPrompts.delete(requestId)
  for (const viewer of viewersByGuestId.get(prompt.guestWebContentsId) ?? []) {
    if (canSeePrompt(viewer, prompt)) {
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
    (options?.isBotShare && (prompt.windowPage || isOwnerOnlyPrompt(prompt.kind)))
  ) {
    return false
  }
  return [...(viewersByGuestId.get(prompt.guestWebContentsId) ?? [])].some(
    (v) => v.pairedDeviceId === pairedDeviceId && canSeePrompt(v, prompt)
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
    if (prompt.guestWebContentsId === guestWebContentsId && canSeePrompt(viewer, prompt)) {
      viewer.show(prompt.request())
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

/** A prompt's details, read once however many places show it (an app name lookup can block). */
export function onceBrowserPagePromptDetails<T>(details: () => T): () => T {
  let read: { value: T } | null = null
  return () => (read ??= { value: details() }).value
}
