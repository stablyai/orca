import type { WebContents } from 'electron'
import {
  crossSiteFrameTargets,
  frameSessionFor,
  settle,
  type GuestSessionCdpSender,
  type ProbeWait
} from './guest-frame-input-sessions'
import type { PointerRoute } from './cross-site-frame-wheel-flush'
import { frameOwnerMapping, type FrameMapping } from './cross-site-frame-geometry'
import {
  assertFrameAnswered,
  assertFrameResponsive,
  frameUnresponsiveError
} from './cross-site-frame-hit-test'
import { cutRoute } from './cross-site-frame-pointer-route'
import { isPlainRecord } from '../../../../shared/validation/plain-record'

// Brings a route kept from an earlier event up to date.

export function needsReattach({ frameIds, sessions }: PointerRoute): boolean {
  return sessions.length < frameIds.length
}

/** The route's frames through current sessions, cut at the first frame that is gone. */
export async function reattachRoute(
  webContents: WebContents,
  send: GuestSessionCdpSender,
  route: PointerRoute
): Promise<PointerRoute> {
  // A fresh list, since Chromium still attaches to a frame that is being removed.
  const targets = await crossSiteFrameTargets(webContents, send, { refresh: true })
  const sessions: string[] = []
  for (const frameId of route.frameIds) {
    const sessionId = targets.has(frameId)
      ? await frameSessionFor(webContents, send, frameId)
      : null
    if (!sessionId) {
      break
    }
    sessions.push(sessionId)
  }
  return cutRoute({ ...route, sessions }, sessions.length)
}

/** A captured drag stays in its frames, which may have scrolled or moved since the press. */
export async function remapCapturedRoute(
  webContents: WebContents,
  send: GuestSessionCdpSender,
  route: PointerRoute,
  wait: ProbeWait
): Promise<PointerRoute> {
  // A frame that hung since the press would hold the held events, and the page's queue, forever.
  for (const sessionId of route.sessions) {
    await assertFrameResponsive(webContents, send, sessionId, wait)
  }
  const frames: FrameMapping[] = []
  for (const [level, frameId] of route.frameIds.entries()) {
    const parentSessionId = level === 0 ? undefined : route.sessions[level - 1]
    const owner = await settle(send('DOM.getFrameOwner', { frameId }, parentSessionId), wait)
    assertFrameAnswered(owner.outcome, parentSessionId)
    const backendNodeId =
      owner.outcome === 'ok' && isPlainRecord(owner.value) ? owner.value.backendNodeId : undefined
    const box =
      typeof backendNodeId === 'number'
        ? await frameOwnerMapping(send, parentSessionId, backendNodeId, wait)
        : null
    assertFrameAnswered(box?.timedOut ? 'timeout' : 'ok', parentSessionId)
    frames.push(box?.mapping ?? route.frames[level])
  }
  return { ...route, frames }
}

/** Whether the innermost frame of the `lost` route is gone, rather than reloaded or moved to another process. */
export async function isFrameRemoved(
  send: GuestSessionCdpSender,
  lost: PointerRoute,
  current: PointerRoute,
  wait: ProbeWait
): Promise<boolean> {
  const frameId = lost.frameIds.at(-1)
  if (!frameId || current.frameIds.includes(frameId)) {
    return false
  }
  const owner = await settle(send('DOM.getFrameOwner', { frameId }, lost.sessions.at(-2)), wait)
  if (owner.outcome === 'timeout') {
    // Unknown: the frame may be gone, and sending its press again would click the page under it.
    throw frameUnresponsiveError()
  }
  return owner.outcome === 'failed'
}
