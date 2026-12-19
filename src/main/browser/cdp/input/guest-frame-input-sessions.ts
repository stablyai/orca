import type { WebContents } from 'electron'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import { isPlainRecord } from '#shared/validation/plain-record'
import { noteFramePointerInput } from '../../guest-lifecycle/input/browser-guest-frame-pointer'

// Orca owns these frame-input sessions; hide their traffic from the agent's CDP client.

export type GuestSessionCdpSender = (
  method: string,
  params: Record<string, unknown>,
  sessionId?: string
) => Promise<unknown>

/** Long waits out a briefly busy page, as Chromium's own input queue does for a desktop tab. */
export type ProbeWait = 'short' | 'long'
// Paused pages, dialogs and hung frames must not block input routing indefinitely.
const PROBE_TIMEOUT_MS: Record<ProbeWait, number> = { short: 500, long: 10_000 }
// Reuse target discovery across bursts of keystrokes.
const TARGET_LIST_TTL_MS = 1_000

type FrameSessions = {
  sessionIdByTargetId: Map<string, string>
  ownedSessionIds: Set<string>
  emulatedSessionIds: Set<string>
  /** Frames of sessions that the agent's client opened, whose traffic stays visible to it. */
  frameIdByClientSession: Map<string, string>
  attachByTargetId: Map<string, Promise<string | null>>
  crossSiteTargets: { ids: CrossSiteFrameTargets; at: number } | null
}

/** Cross-site frame target ids, each with the id of the frame that hosts it. */
export type CrossSiteFrameTargets = ReadonlyMap<string, string | null>

const frameSessionsByGuest = new WeakMap<WebContents, FrameSessions>()
const forgetGuestSessionListeners = new Set<(webContents: WebContents) => void>()

export function onForgetGuestFrameSessions(listener: (webContents: WebContents) => void): void {
  forgetGuestSessionListeners.add(listener)
}

function frameSessionsFor(webContents: WebContents): FrameSessions {
  let sessions = frameSessionsByGuest.get(webContents)
  if (!sessions) {
    sessions = {
      sessionIdByTargetId: new Map(),
      ownedSessionIds: new Set(),
      emulatedSessionIds: new Set(),
      frameIdByClientSession: new Map(),
      attachByTargetId: new Map(),
      crossSiteTargets: null
    }
    frameSessionsByGuest.set(webContents, sessions)
  }
  return sessions
}

export function readRecord(value: unknown, key: string): Record<string, unknown> | null {
  if (value === null || typeof value !== 'object' || !(key in value)) {
    return null
  }
  const field: unknown = Object.getOwnPropertyDescriptor(value, key)?.value
  return field !== null && typeof field === 'object' && !Array.isArray(field)
    ? Object.fromEntries(Object.entries(field))
    : null
}

export function readString(value: Record<string, unknown> | null, key: string): string | null {
  const field = value?.[key]
  return typeof field === 'string' ? field : null
}

export type Settled<T> = { outcome: 'ok'; value: T } | { outcome: 'failed' | 'timeout' }

export async function settle<T>(
  request: Promise<T>,
  wait: ProbeWait = 'short'
): Promise<Settled<T>> {
  const answer = request.then(
    (value): Settled<T> => ({ outcome: 'ok', value }),
    (): Settled<T> => ({ outcome: 'failed' })
  )
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      answer,
      new Promise<Settled<T>>((resolve) => {
        timer = setTimeout(() => resolve({ outcome: 'timeout' }), PROBE_TIMEOUT_MS[wait])
      })
    ])
  } finally {
    clearTimeout(timer)
  }
}

export async function settleWithin<T>(request: Promise<T>, fallback: T): Promise<T> {
  const settled = await settle(request)
  return settled.outcome === 'ok' ? settled.value : fallback
}

/** Hide Orca-owned session traffic that the agent's client did not request. */
export function isOrcaFrameSessionTraffic(
  webContents: WebContents,
  method: string,
  params: Record<string, unknown> | undefined,
  sessionId: string | undefined
): boolean {
  const sessions = frameSessionsByGuest.get(webContents)
  if (!sessions) {
    return false
  }
  if (sessionId && sessions.ownedSessionIds.has(sessionId)) {
    return true
  }
  if (method !== 'Target.attachedToTarget' && method !== 'Target.detachedFromTarget') {
    return false
  }
  const eventSessionId = readString(params ?? null, 'sessionId')
  const targetId = readString(readRecord(params, 'targetInfo'), 'targetId')
  const owned = eventSessionId !== null && sessions.ownedSessionIds.has(eventSessionId)
  if (method === 'Target.detachedFromTarget' && eventSessionId) {
    forgetFrameSession(webContents, eventSessionId)
    sessions.ownedSessionIds.delete(eventSessionId)
  }
  // Chromium emits attachedToTarget before answering the pending attach.
  return owned || (targetId !== null && sessions.attachByTargetId.has(targetId))
}

export function forgetFrameSession(webContents: WebContents, sessionId: string): void {
  const sessions = frameSessionsFor(webContents)
  sessions.emulatedSessionIds.delete(sessionId)
  sessions.frameIdByClientSession.delete(sessionId)
  for (const [targetId, cached] of sessions.sessionIdByTargetId) {
    if (cached === sessionId) {
      sessions.sessionIdByTargetId.delete(targetId)
    }
  }
}

export function frameIdOfSession(webContents: WebContents, sessionId: string): string | undefined {
  const { sessionIdByTargetId, frameIdByClientSession } = frameSessionsFor(webContents)
  return (
    frameIdByClientSession.get(sessionId) ??
    [...sessionIdByTargetId].find(([, cached]) => cached === sessionId)?.[0]
  )
}

/** Remembers the frame of a session that the agent's client opened. */
export function noteClientFrameSession(
  webContents: WebContents,
  method: string,
  params: Record<string, unknown> | undefined
): void {
  const sessionId = readString(params ?? null, 'sessionId')
  const frameId = readString(readRecord(params, 'targetInfo'), 'targetId')
  if (method === 'Target.attachedToTarget' && sessionId && frameId) {
    frameSessionsFor(webContents).frameIdByClientSession.set(sessionId, frameId)
  }
}

/** After a debugger detach, which ends every session it opened. */
export function forgetGuestFrameSessions(webContents: WebContents): void {
  frameSessionsByGuest.delete(webContents)
  for (const listener of forgetGuestSessionListeners) {
    listener(webContents)
  }
}

/**
 * Opens a session that stays hidden from the agent's client. Chromium reports it while it takes the
 * command, so the attach has to be listed as pending before it is sent.
 */
function attachHiddenSession(
  sessions: FrameSessions,
  send: GuestSessionCdpSender,
  targetId: string,
  onAttached: (sessionId: string) => void = () => {}
): Promise<string | null> {
  const attach = Promise.resolve()
    .then(() => send('Target.attachToTarget', { targetId, flatten: true }))
    .then((attached) => {
      const sessionId = readString(isPlainRecord(attached) ? attached : null, 'sessionId')
      if (sessionId) {
        // Late sessions remain owned so their events stay hidden.
        sessions.ownedSessionIds.add(sessionId)
        onAttached(sessionId)
      }
      return sessionId
    })
    .catch(() => null)
    .finally(() => {
      if (sessions.attachByTargetId.get(targetId) === attach) {
        sessions.attachByTargetId.delete(targetId)
      }
    })
  sessions.attachByTargetId.set(targetId, attach)
  return attach
}

/** Share concurrent attaches and retain sessions that answer after the caller times out. */
export async function frameSessionFor(
  webContents: WebContents,
  send: GuestSessionCdpSender,
  targetId: string
): Promise<string | null> {
  const sessions = frameSessionsFor(webContents)
  const cached = sessions.sessionIdByTargetId.get(targetId)
  if (cached) {
    return cached
  }
  const attach =
    sessions.attachByTargetId.get(targetId) ??
    attachHiddenSession(sessions, send, targetId, (sessionId) =>
      sessions.sessionIdByTargetId.set(targetId, sessionId)
    )
  return await settleWithin(attach, null)
}

function cachedCrossSiteFrameTargets(sessions: FrameSessions): CrossSiteFrameTargets | null {
  const cached = sessions.crossSiteTargets
  return cached && Date.now() - cached.at < TARGET_LIST_TTL_MS ? cached.ids : null
}

export async function crossSiteFrameTargets(
  webContents: WebContents,
  send: GuestSessionCdpSender,
  { refresh }: { refresh: boolean }
): Promise<CrossSiteFrameTargets> {
  const sessions = frameSessionsFor(webContents)
  const cached = refresh ? null : cachedCrossSiteFrameTargets(sessions)
  if (cached) {
    return cached
  }
  // Chromium lists every page's targets; the filter keeps other pages' and workers' out of the reply.
  const response = await settleWithin(
    send('Target.getTargets', { filter: [{ type: 'iframe' }] }),
    null
  )
  const infos =
    response !== null && typeof response === 'object' && 'targetInfos' in response
      ? Object.getOwnPropertyDescriptor(response, 'targetInfos')?.value
      : null
  // Still every page's frames, not only this guest's.
  const ids = new Map<string, string | null>()
  if (Array.isArray(infos)) {
    for (const info of infos) {
      if (info !== null && typeof info === 'object') {
        const record = Object.fromEntries(Object.entries(info))
        const targetId = readString(record, 'targetId')
        if (record.type === 'iframe' && targetId) {
          ids.set(targetId, readString(record, 'parentFrameId'))
        }
      }
    }
  }
  if (Array.isArray(infos)) {
    // Detach events only reach a proxy client, so drop sessions of frames that are gone here.
    for (const [targetId, sessionId] of sessions.sessionIdByTargetId) {
      if (!ids.has(targetId)) {
        sessions.sessionIdByTargetId.delete(targetId)
        sessions.ownedSessionIds.delete(sessionId)
        sessions.emulatedSessionIds.delete(sessionId)
      }
    }
  }
  sessions.crossSiteTargets = { ids, at: Date.now() }
  return ids
}

/** Whether the frame is out of process: a cached hit, or else one fresh listing, which sees a frame that just loaded. */
export async function isCrossSiteFrameTarget(
  webContents: WebContents,
  send: GuestSessionCdpSender,
  frameId: string
): Promise<boolean> {
  return (
    cachedCrossSiteFrameTargets(frameSessionsFor(webContents))?.has(frameId) ||
    (await crossSiteFrameTargets(webContents, send, { refresh: true })).has(frameId)
  )
}

export async function emulateFrameFocus(
  webContents: WebContents,
  send: GuestSessionCdpSender,
  sessionId: string
): Promise<void> {
  const sessions = frameSessionsFor(webContents)
  if (!sessions.emulatedSessionIds.has(sessionId)) {
    // Editors need document.hasFocus(); cache successful emulation but keep input best effort.
    const enable = (): Promise<boolean> =>
      send('Emulation.setFocusEmulationEnabled', { enabled: true }, sessionId).then(
        () => true,
        () => false
      )
    if ((await enable()) || (await enable())) {
      sessions.emulatedSessionIds.add(sessionId)
    }
  }
}

export async function sendFrameSessionInput(
  webContents: WebContents,
  send: GuestSessionCdpSender,
  sessionId: string,
  method: string,
  params: Record<string, unknown>
): Promise<unknown> {
  noteFramePointerInput(webContents, method, params)
  await emulateFrameFocus(webContents, send, sessionId)
  return await send(method, params, sessionId)
}

// Bounds the caller's wait; Electron cannot cancel the attach itself.
const PAGE_SESSION_ATTACH_TIMEOUT_MS = 8_000
const ATTACH_TIMED_OUT = Symbol('attach-timed-out')

/** A second CDP session on the page itself, hidden from the agent's client like frame sessions. */
export async function attachOrcaPageSession(
  webContents: WebContents,
  send: GuestSessionCdpSender
): Promise<string> {
  const info = await withTimeout(
    send('Target.getTargetInfo', {}),
    PAGE_SESSION_ATTACH_TIMEOUT_MS,
    null
  )
  const targetId = readString(readRecord(info, 'targetInfo'), 'targetId')
  if (!targetId) {
    throw new Error('The page has no CDP target.')
  }
  const sessions = frameSessionsFor(webContents)
  const attach = attachHiddenSession(sessions, send, targetId)
  const sessionId = await withTimeout<string | null | typeof ATTACH_TIMED_OUT>(
    attach,
    PAGE_SESSION_ATTACH_TIMEOUT_MS,
    ATTACH_TIMED_OUT
  )
  if (sessionId === ATTACH_TIMED_OUT) {
    // Nobody will own a session that answers late; end it, still hidden, when it does.
    void attach.then(async (late) => {
      if (late) {
        await send('Target.detachFromTarget', { sessionId: late }).catch(() => {})
        sessions.ownedSessionIds.delete(late)
      }
    })
    throw new Error('Timed out opening another CDP session for the page.')
  }
  if (!sessionId) {
    throw new Error('The page refused another CDP session.')
  }
  return sessionId
}

/** After its detach: Chromium reports the detach before answering it, so the event stayed hidden. */
export function releaseOrcaPageSession(webContents: WebContents, sessionId: string): void {
  frameSessionsByGuest.get(webContents)?.ownedSessionIds.delete(sessionId)
}

/** Best effort: a closed debugger already ended the session. */
export async function detachOrcaPageSession(
  webContents: WebContents,
  send: GuestSessionCdpSender,
  sessionId: string
): Promise<void> {
  await send('Target.detachFromTarget', { sessionId }).catch(() => {})
  releaseOrcaPageSession(webContents, sessionId)
}
