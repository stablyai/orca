import WebSocket from 'ws'
import { resolveOrg } from './control-room-service'
import { engineHeaders } from './engine-http-client'
import { readOrgEngineToken } from './org-registry'

const FIRST_RETRY_MS = 500
const MAX_RETRY_MS = 30_000
/** The engine pings every 5 seconds, so this long without a word is a lost connection. */
const SILENCE_MS = 15_000
const HANDSHAKE_MS = 6_000

/** One connection to an engine's live events, until it closes. True when it had opened. */
function followEvents(
  engineUrl: string,
  token: string,
  onEvent: () => void,
  signal: AbortSignal
): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new WebSocket(`${engineUrl.replace(/^http/, 'ws').replace(/\/+$/, '')}/events`, {
      headers: engineHeaders(token),
      handshakeTimeout: HANDSHAKE_MS
    })
    let opened = false
    let silence: NodeJS.Timeout | undefined
    const heard = (): void => {
      clearTimeout(silence)
      silence = setTimeout(() => socket.terminate(), SILENCE_MS)
    }
    const stop = (): void => socket.terminate()
    signal.addEventListener('abort', stop, { once: true })
    heard()
    socket.on('ping', heard)
    // The first message says that the stream is ready; what changed before it was never announced.
    socket.on('message', () => {
      opened = true
      heard()
      onEvent()
    })
    // 'close' follows every error.
    socket.on('error', () => {})
    socket.on('close', () => {
      clearTimeout(silence)
      signal.removeEventListener('abort', stop)
      resolve(opened)
    })
  })
}

const pause = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal.addEventListener('abort', done, { once: true })
  })

/** Calls `onChange` for every change in the organisation's engine, over any number of reconnects. */
export async function watchQuiboOrgChanges(
  orgName: string,
  onChange: () => void,
  signal: AbortSignal,
  userDataPath?: string
): Promise<void> {
  let retryMs = FIRST_RETRY_MS
  while (!signal.aborted) {
    // Read every time: the address or the token may have changed since.
    const org = await resolveOrg(orgName, userDataPath)
    if (!org) {
      return
    }
    const token = await readOrgEngineToken(org.engineTokenFile)
    if (signal.aborted) {
      return
    }
    const opened =
      token !== null &&
      token !== '' &&
      (await followEvents(org.engineUrl, token, onChange, signal).catch(() => false))
    retryMs = opened ? FIRST_RETRY_MS : Math.min(retryMs * 2, MAX_RETRY_MS)
    if (!signal.aborted) {
      await pause(retryMs, signal)
    }
  }
}
