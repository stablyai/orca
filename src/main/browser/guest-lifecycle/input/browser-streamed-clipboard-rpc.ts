import type { WebContents } from 'electron'
import { listBrowserRouteGuestPopups } from '../../routing/guest-authority/browser-route-guest-popup-ownership'
import { getActiveRpcCaller } from '../../../runtime/rpc/callers/active-call'
import {
  isAgentRpcCaller,
  type RpcCallerIdentity
} from '../../../runtime/rpc/callers/rpc-caller-identity'
import { isBrowserEngineSidecarLaunch } from '../../../runtime/rpc/callers/browser-engine-sidecar-launch'
import {
  ensureStreamedBrowserClipboardArmed,
  isGuestArmedForClipboard,
  isServerPageForClipboard
} from './browser-streamed-clipboard-arming'
import {
  beginStreamedBrowserClipboardCapture,
  clearStreamedBrowserClipboardCredit,
  clearStreamedBrowserClipboardCredits,
  hasBrowserClipboardViewers,
  type StreamedBrowserClipboardCaptureHandle,
  watchStreamedClipboardGuestLifecycle
} from './browser-streamed-clipboard-capture'

export type StreamedBrowserClipboardCaptureOption = true | string

const activePersonDeviceId = (): string | null => {
  const c = getActiveRpcCaller()
  return c?.kind === 'paired-device' && !isAgentRpcCaller(c) ? c.deviceId : null
}

const isGuestClipboardEligible = (id: number): boolean =>
  hasBrowserClipboardViewers(id) || isServerPageForClipboard(id)

export const resolveViewerClipboardCapture = (
  p: { captureClipboard?: true; clipboardViewerId?: string },
  caller: RpcCallerIdentity | undefined
): StreamedBrowserClipboardCaptureOption | undefined =>
  p.captureClipboard !== true
    ? undefined
    : isBrowserEngineSidecarLaunch()
      ? p.clipboardViewerId || true
      : caller && !isAgentRpcCaller(caller)
        ? true
        : undefined

export const clearStreamedBrowserClipboardCreditOnAgentWithdraw = (
  guestIds: Iterable<number | null>,
  ownerTabId?: string | null,
  resolveTabId?: (guestId: number) => string | null
): void => {
  if (isBrowserEngineSidecarLaunch()) {
    return
  }
  const popups =
    ownerTabId && resolveTabId
      ? listBrowserRouteGuestPopups().filter((p) => resolveTabId(p) === ownerTabId)
      : []
  clearStreamedBrowserClipboardCredits([...guestIds, ...popups])
}

export const clearStreamedBrowserClipboardCreditForCaller = (
  id: number,
  personRunning: boolean
): void => clearStreamedBrowserClipboardCredit(id, personRunning ? activePersonDeviceId() : null)

/** Arms eligible frames for a streamed viewer or server page ahead of capture-eligible input. */
export async function armViewerClipboardCapture(
  guest: WebContents,
  capture?: StreamedBrowserClipboardCaptureOption
): Promise<void> {
  if (!capture || !isGuestClipboardEligible(guest.id)) {
    return
  }
  await ensureStreamedBrowserClipboardArmed(guest, watchStreamedClipboardGuestLifecycle, () =>
    isGuestClipboardEligible(guest.id)
  )
}

export const beginActiveViewerClipboardCapture = (
  guest: WebContents,
  capture?: StreamedBrowserClipboardCaptureOption
): StreamedBrowserClipboardCaptureHandle | undefined =>
  capture
    ? beginStreamedBrowserClipboardCapture(
        guest,
        typeof capture === 'string' && isBrowserEngineSidecarLaunch()
          ? capture
          : activePersonDeviceId()
      )
    : undefined

/** Arms before press/release capture and clears/pre-arms on inert viewer hover or scroll. */
export async function prepareViewerPointerClipboard(
  guest: WebContents,
  type: string,
  person: boolean,
  capture?: StreamedBrowserClipboardCaptureOption
): Promise<void> {
  if (capture) {
    await armViewerClipboardCapture(guest, capture)
  }
  if (type !== 'mouseMoved' && type !== 'mouseWheel') {
    return
  }
  const id = guest.id
  if (!isBrowserEngineSidecarLaunch()) {
    clearStreamedBrowserClipboardCreditForCaller(id, person)
  }
  // Pre-arm on a viewer's first hover or scroll so the bridge is already installed before copy clicks.
  if (person && hasBrowserClipboardViewers(id) && !isGuestArmedForClipboard(id)) {
    void ensureStreamedBrowserClipboardArmed(guest, watchStreamedClipboardGuestLifecycle, () =>
      hasBrowserClipboardViewers(id)
    )
  }
}

export async function runWithViewerClipboardCapture<T extends object>(
  guest: WebContents,
  capture: StreamedBrowserClipboardCaptureOption | undefined,
  run: () => Promise<T>,
  options?: { arm?: boolean }
): Promise<T> {
  if (options?.arm !== false) {
    await armViewerClipboardCapture(guest, capture)
  }
  const clip = beginActiveViewerClipboardCapture(guest, capture)
  let ok = false
  try {
    const res = await run()
    ok = true
    return clip ? { ...res, ...clip.result() } : res
  } finally {
    clip?.close({ grantAsyncCredit: ok })
  }
}

export const runPreparedViewerClipboardCapture = <T extends object>(
  guest: WebContents,
  capture: StreamedBrowserClipboardCaptureOption | undefined,
  run: () => Promise<T>
): Promise<T> => runWithViewerClipboardCapture(guest, capture, run, { arm: false })
