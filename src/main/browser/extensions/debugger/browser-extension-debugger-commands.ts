import { isPlainRecord } from '#shared/validation/plain-record'
import { browserManager } from '../../guest-lifecycle/manager/browser-manager'
import { captureScreenshot } from '../../cdp/commands/cdp-screenshot'
import { waitForGuestFirstPaint } from '../../cdp/debugger/guest-first-paint'
import { sendGuestCdpCommand } from '../../cdp/debugger/guest-cdp-command'
import { dispatchGuestAgentInput } from '../../cdp/input/guest-agent-input-dispatch'
import {
  isEmbeddedGuest,
  pageInputRouteUnavailableError,
  routePageTextInsertion
} from '../../cdp/input/guest-direct-key-input'
import { resolveFocusedFrameRoute } from '../../cdp/input/guest-focused-frame-route'
import {
  runWithInputDeliveryFence,
  type FencedHeldInput
} from '../../cdp/input/input-delivery-fence'
import {
  readRecord,
  readString,
  type GuestSessionCdpSender
} from '../../cdp/input/guest-frame-input-sessions'
import { releaseDebuggerHeldInput } from './browser-extension-debugger-held-input'
import {
  filterAuthorizedDebuggerCookies,
  isDebuggableUrl,
  screenDebuggerCommand,
  type DebuggerCommandAccess
} from './browser-extension-debugger-policy'

export { releaseDebuggerHeldInput }

// Stateless page input takes Orca's own route (focus guard, hidden panes, viewport scale);
// everything else stays on the extension's session so its domain state is its own.
const ROUTED_INPUT_METHODS = new Set([
  'Input.dispatchMouseEvent',
  'Input.dispatchKeyEvent',
  'Input.dispatchTouchEvent',
  'Input.imeSetComposition',
  'Input.insertText',
  'Input.synthesizeTapGesture'
])

export type DebuggerCommandTarget = {
  contents: Electron.WebContents
  extensionId: string
  access?: DebuggerCommandAccess
  /** The extension's own CDP session on the page. */
  sessionId: string
  /** A frame or worker session the extension reached under it. */
  childSessionId: string | undefined
  /** Held key/pointer/touch presses owned by this attachment. */
  heldInputs?: Map<string, FencedHeldInput>
  isChildSessionAdmitted?: (childSessionId: string) => boolean
  revokeChildSession?: (childSessionId: string) => void
  /** Throws once the attachment ended; input still waiting must not reach the page. */
  assertLive: () => void
}

async function readFrameTargetUrl(
  sendRoot: GuestSessionCdpSender,
  frameSessionId: string
): Promise<string> {
  const info = await sendRoot('Target.getTargetInfo', {}, frameSessionId)
  return readString(readRecord(info, 'targetInfo'), 'url') ?? ''
}

async function sendInput(
  target: DebuggerCommandTarget,
  method: string,
  params: Record<string, unknown>
): Promise<unknown> {
  const { contents, extensionId, assertLive, heldInputs } = target
  const sendRoot: GuestSessionCdpSender = (rootMethod, rootParams, rootSessionId) =>
    sendGuestCdpCommand(contents, rootMethod, rootParams, rootSessionId)
  await waitForGuestFirstPaint(contents, sendRoot, () =>
    browserManager.holdPaintForCapture(contents.id)
  )
  assertLive()
  // Focus routing picks a cross-site frame the extension may not be allowed to attach to.
  const assertFrameDebuggable = async (frameSessionId: string): Promise<void> => {
    const url = await readFrameTargetUrl(sendRoot, frameSessionId)
    if (!url || !isDebuggableUrl(extensionId, url)) {
      throw new Error('Cannot send input to the focused frame')
    }
  }
  // Popout windows take the root CDP path instead of guest widget routing, so verify focus first.
  if (
    !isEmbeddedGuest(contents) &&
    (method === 'Input.dispatchKeyEvent' ||
      method === 'Input.insertText' ||
      method === 'Input.imeSetComposition')
  ) {
    const route = await resolveFocusedFrameRoute(contents, sendRoot)
    if (route.kind === 'unknown' || (route.kind === 'widget' && route.unconfirmed)) {
      throw pageInputRouteUnavailableError()
    }
    if (route.kind === 'session') {
      await assertFrameDebuggable(route.sessionId)
    }
    assertLive()
  }
  const sendWhileLive: GuestSessionCdpSender = async (inputMethod, inputParams, inputSessionId) => {
    // The focus guard and frame routing await between here and delivery.
    if (inputMethod.startsWith('Input.')) {
      if (inputSessionId) {
        await assertFrameDebuggable(inputSessionId)
      }
      assertLive()
    }
    return sendRoot(inputMethod, inputParams, inputSessionId)
  }
  return runWithInputDeliveryFence(
    assertLive,
    async () => {
      if (method === 'Input.insertText') {
        return (await routePageTextInsertion(contents, sendWhileLive)).deliver(params)
      }
      return dispatchGuestAgentInput({
        webContents: contents,
        method,
        params,
        sessionId: undefined,
        send: sendWhileLive,
        guardFocus: () => browserManager.guardUserFocusForAgentInput(contents.id)
      })
    },
    heldInputs
  )
}

function sanitizeNavigationHistory(extensionId: string, response: unknown): unknown {
  if (!isPlainRecord(response) || !Array.isArray(response.entries)) {
    return response
  }
  const entries = response.entries.map((entry) => {
    if (!isPlainRecord(entry) || typeof entry.url !== 'string') {
      return entry
    }
    if (entry.url !== '' && isDebuggableUrl(extensionId, entry.url)) {
      return entry
    }
    return { ...entry, url: '', userTypedURL: '', title: '' }
  })
  return { ...response, entries }
}

async function sendCookiesCommand(
  contents: Electron.WebContents,
  access: DebuggerCommandAccess,
  params: Record<string, unknown>,
  sessionId: string
): Promise<unknown> {
  const urls = Array.isArray(params.urls)
    ? params.urls.filter((url): url is string => typeof url === 'string')
    : []
  if (urls.length === 0) {
    return { cookies: [] }
  }
  const raw = await sendGuestCdpCommand(
    contents,
    'Network.getCookies',
    { ...params, urls },
    sessionId
  )
  return filterAuthorizedDebuggerCookies(access, urls, raw)
}

async function runChildSessionCommand(
  target: DebuggerCommandTarget,
  childSessionId: string,
  method: string,
  params: Record<string, unknown>
): Promise<unknown> {
  const { contents, extensionId, assertLive, heldInputs } = target
  const assertChildLive = (): void => {
    assertLive()
    if (target.isChildSessionAdmitted && !target.isChildSessionAdmitted(childSessionId)) {
      throw new Error('Detached while handling command.')
    }
  }
  const sendRoot: GuestSessionCdpSender = (rootMethod, rootParams, rootSessionId) =>
    sendGuestCdpCommand(contents, rootMethod, rootParams, rootSessionId)
  assertChildLive()
  const childUrl = await readFrameTargetUrl(sendRoot, childSessionId)
  if (!childUrl || !isDebuggableUrl(extensionId, childUrl)) {
    target.revokeChildSession?.(childSessionId)
    throw new Error('Cannot access contents of this frame')
  }
  assertChildLive()
  const childAccess: DebuggerCommandAccess = {
    ...(target.access ?? { extensionId }),
    targetUrl: childUrl
  }
  const screened = screenDebuggerCommand(childAccess, method, params)
  if (screened.refusal !== null) {
    throw new Error(screened.refusal)
  }
  const nextParams = screened.params
  if (method === 'Network.getCookies') {
    return sendCookiesCommand(contents, childAccess, nextParams, childSessionId)
  }
  if (!method.startsWith('Input.')) {
    return sendGuestCdpCommand(contents, method, nextParams, childSessionId)
  }
  return runWithInputDeliveryFence(
    assertChildLive,
    () =>
      dispatchGuestAgentInput({
        webContents: contents,
        method,
        params: nextParams,
        sessionId: childSessionId,
        send: sendRoot,
        guardFocus: () => browserManager.guardUserFocusForAgentInput(contents.id)
      }),
    heldInputs
  )
}

export async function runDebuggerCommand(
  target: DebuggerCommandTarget,
  method: string,
  params: Record<string, unknown>
): Promise<unknown> {
  const { contents, extensionId, childSessionId, assertLive, heldInputs } = target
  // Never raise a tab or take focus for a page's sake (#20595).
  if (method === 'Page.bringToFront') {
    return {}
  }
  if (childSessionId !== undefined) {
    return runChildSessionCommand(target, childSessionId, method, params)
  }
  if (ROUTED_INPUT_METHODS.has(method)) {
    return sendInput(target, method, params)
  }
  // A hidden pane draws no frame on its own.
  if (method === 'Page.captureScreenshot') {
    return runWithInputDeliveryFence(assertLive, () =>
      captureScreenshot(contents, params, () => browserManager.holdPaintForCapture(contents.id))
    )
  }
  // CDP reload can destroy a guest's target during a process swap.
  if (method === 'Page.reload') {
    const unsupported = Object.keys(params).find((key) => key !== 'ignoreCache')
    if (unsupported) {
      throw new Error(`Page.reload parameter '${unsupported}' is not supported`)
    }
    if (params.ignoreCache === true) {
      contents.reloadIgnoringCache()
    } else {
      contents.reload()
    }
    return {}
  }
  const access = target.access ?? { extensionId, targetUrl: contents.getURL() }
  if (method === 'Network.getCookies') {
    return sendCookiesCommand(contents, access, params, target.sessionId)
  }
  if (method === 'Page.getNavigationHistory') {
    const raw = await sendGuestCdpCommand(contents, method, params, target.sessionId)
    return sanitizeNavigationHistory(extensionId, raw)
  }
  if (method === 'Page.navigateToHistoryEntry') {
    const history = await sendGuestCdpCommand(
      contents,
      'Page.getNavigationHistory',
      {},
      target.sessionId
    )
    const entries = isPlainRecord(history) && Array.isArray(history.entries) ? history.entries : []
    const entry = entries.find(
      (candidate) => isPlainRecord(candidate) && candidate.id === params.entryId
    )
    if (
      !isPlainRecord(entry) ||
      typeof entry.url !== 'string' ||
      !entry.url ||
      !isDebuggableUrl(extensionId, entry.url)
    ) {
      throw new Error('Cannot navigate to this history entry')
    }
  }
  if (method.startsWith('Input.')) {
    return runWithInputDeliveryFence(
      assertLive,
      () => sendGuestCdpCommand(contents, method, params, target.sessionId),
      heldInputs
    )
  }
  return sendGuestCdpCommand(contents, method, params, target.sessionId)
}
