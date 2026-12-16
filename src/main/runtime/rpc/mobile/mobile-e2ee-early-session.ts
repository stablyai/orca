import type { WebSocket } from 'ws'
import { DesktopMobileE2EEV2Session } from './e2ee/mobile-e2ee-v2-desktop-session'
import { parseRemoteRuntimeJsonText } from '../../../../shared/remote-runtime/requests/remote-runtime-request-frames'

export type PreparedEarlyRelayE2EE = {
  readyJson: string
  attach: (ws: WebSocket) => void
}

/** Validates a phone's early e2ee_hello v2 from relay conn-open and prepares a one-shot attach handle. */
export function prepareEarlyRelayE2EESession(args: {
  e2eeHelloJson: string
  serverSecretKey: Uint8Array
  relayHostId: string
  getClosedWith: () => { code: number; reason: string } | null
  hasChannel: (ws: WebSocket) => boolean
  attachSession: (ws: WebSocket, session: DesktopMobileE2EEV2Session) => void
}): PreparedEarlyRelayE2EE | null {
  if (args.getClosedWith()) {
    return null
  }
  let hello: Record<string, unknown>
  try {
    const parsed = parseRemoteRuntimeJsonText(args.e2eeHelloJson)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null
    }
    hello = { ...parsed }
  } catch {
    return null
  }
  if (hello.type !== 'e2ee_hello' || hello.v !== 2) {
    return null
  }
  const session = DesktopMobileE2EEV2Session.create({
    hello,
    serverSecretKey: args.serverSecretKey,
    expectedContext: { transport: 'relay', relayHostId: args.relayHostId }
  })
  if (!session) {
    return null
  }
  return {
    readyJson: JSON.stringify(session.ready),
    attach: (ws: WebSocket) => {
      const closedWith = args.getClosedWith()
      if (closedWith) {
        ws.close(closedWith.code, closedWith.reason)
        return
      }
      if (!args.hasChannel(ws)) {
        args.attachSession(ws, session)
      }
    }
  }
}
