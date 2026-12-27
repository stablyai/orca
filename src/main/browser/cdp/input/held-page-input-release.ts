import type { WebContents } from 'electron'
import type { AgentInputFocusGuard } from './agent-input-focus-guard'
import { withAgentInputInjection } from './agent-input-injection'
import { cdpPointerStateFor, releaseCdpPointerButton } from './cdp-pointer-input'
import { normalizeCdpPointerButton } from './cdp-pointer-targets'
import { cancelPressInFrame, takeFrameDragCancel } from './cross-site-frame-html-drag'
import { dispatchPageKeyEvent } from './guest-direct-key-input'
import { frameSessionFor, type GuestSessionCdpSender } from './guest-frame-input-sessions'
import { endPressCapture } from './pressed-pointer-route'
import { acquireElectronDebugger } from '../debugger/electron-debugger-lease'
import { sendGuestCdpCommand } from '../debugger/guest-cdp-command'
import { rawGuestSender } from '../debugger/guest-cdp-raw-sender'
import {
  forgetRemoteCliHeldMousePress,
  type HeldInputRelease
} from '../../routing/input-ownership/remote-cli-page-admission'

/** Straight to the frame that got the press: routing would probe it, or pick a later press's frame. */
async function releaseHeldMouseButton(
  webContents: WebContents,
  { method, params, releaseButton, frameId }: HeldInputRelease
): Promise<void> {
  const button = normalizeCdpPointerButton(String(releaseButton ?? params.button))
  // Held input belongs to an SSH host's orca CLI, an agent.
  const state = cdpPointerStateFor(webContents, 'agent')
  releaseCdpPointerButton(state, button)
  // Neutral cancel sends button:'none', so retire the original press ID explicitly to prevent duplicate teardown.
  forgetRemoteCliHeldMousePress(webContents.id, button)
  // Preserve other callers' held buttons when releasing this one.
  const buttons = endPressCapture(webContents, frameId, state.buttons)
  const dragCancel = takeFrameDragCancel(webContents, frameId)
  const send = rawGuestSender(webContents, method)
  const sessionId = frameId ? await frameSessionFor(webContents, send, frameId) : undefined
  if (sessionId === null) {
    return
  }
  await withAgentInputInjection(
    webContents,
    () => cancelPressInFrame(send, sessionId, dragCancel, buttons),
    { keyboard: false }
  )
}

/** Release input held by a revoked host, routing keys to the focused frame. */
export async function releaseHeldPageInput(
  webContents: WebContents,
  release: HeldInputRelease,
  guardFocus: AgentInputFocusGuard
): Promise<unknown> {
  const send: GuestSessionCdpSender = (method, params, sessionId) =>
    sendGuestCdpCommand(webContents, method, params, sessionId)
  // The command's debugger lease may already have detached.
  const lease = acquireElectronDebugger(webContents)
  try {
    if (release.method === 'Input.dispatchKeyEvent') {
      return await dispatchPageKeyEvent(webContents, release.params, send, guardFocus)
    }
    if (release.method !== 'Input.dispatchMouseEvent') {
      return await send(release.method, release.params)
    }
    return await releaseHeldMouseButton(webContents, release)
  } finally {
    lease.release()
  }
}
