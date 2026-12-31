import type { HostStatusReply } from '../../transport/hosts/host-status-reply-schema'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../../transport/connection/connection-state'
import {
  readBridgeConnectionSnapshot,
  type BridgeConnectionSnapshot
} from '../bridge/protocol/bridge-connection-snapshot'
import { bridgePendingRequestCap } from '../bridge/protocol/bridge-caps'
import { isPhoneOnlyNativeVerb } from '../bridge/native-capabilities/bridge-native-verbs'
import { browserViewWaitsFor } from '../bridge/native-capabilities/bridge-browser-verbs'
import type { BridgeClientMessage } from '../bridge/protocol/bridge-envelope'
import { BridgeCapExceededError, BridgeHostDisposedError } from './bridge-host-errors'

export type DesktopBound = Extract<BridgeClientMessage, { type: 'request' | 'subscribe' }>

// Requests and streams are the frames that can reach the desktop; everything else stays on the phone.
export function isDesktopBound(message: BridgeClientMessage): message is DesktopBound {
  return message.type === 'request' || message.type === 'subscribe'
}

type BridgeVerdictHold = {
  // A connection whose verdict has not opened is still handshaking to the page.
  snapshot: (client: RpcClient, state?: ConnectionState) => BridgeConnectionSnapshot
  // False when the frame waits for the verdict (or is refused), or cancels one that waits.
  admit: (message: BridgeClientMessage) => boolean
  // True when a reconnect's re-send of an open page stream waits for the verdict.
  holdReplay: (id: string, resend: () => void) => boolean
  // On the verdict opening: re-send init if what the page last heard changed, then send what waited.
  publish: (resendInit: () => void, dispatch: (message: DesktopBound) => void) => void
  connectionLost: () => void
  // Sends the waiting frames `bypassesVerdict` now names (it names more once it has loaded).
  releaseBypassing: (dispatch: (message: DesktopBound) => void) => void
  // The document ended; parked frames never left the phone, so a disposal fails them definitely.
  settle: (notify: boolean) => void
  noteInit: () => void
}

// Fail closed: nothing reaches the desktop before this connection's verdict opens the document's window.
// Frames wait unless marked failWhenDisconnected, as they would in the native client during a reconnect.
export function createBridgeVerdictHold(
  readHostStatus: (() => HostStatusReply | null) | undefined,
  sendError: (id: string, error: unknown) => void,
  isConnected: () => boolean,
  // A frame bound for another host than this connection's, which its verdict says nothing about.
  bypassesVerdict: (message: DesktopBound) => boolean = () => false,
  bypassesSettled: () => boolean = () => true
): BridgeVerdictHold {
  // Absent only in harnesses that model no connection verdict.
  const open = (): boolean => readHostStatus === undefined || readHostStatus() !== null
  let openAtInit: boolean | null = null
  let parked: DesktopBound[] = []
  // Parked frames a lost connection fails, unless `bypassesVerdict` names them once it settles.
  const lost = new Set<DesktopBound>()
  // Keyed by page stream id: a later connection's re-send replaces the one it superseded.
  const replays = new Map<string, () => void>()
  // While anything waits, later frames wait behind it so the verdict's flush keeps page order.
  const passes = (): boolean => open() && parked.length === lost.size && replays.size === 0
  const take = (): DesktopBound[] => {
    const taken = parked.filter((message) => !lost.has(message))
    parked = parked.filter((message) => lost.has(message))
    return taken
  }
  const failsOffline = (message: DesktopBound): boolean =>
    message.type === 'request' && message.options?.failWhenDisconnected === true
  const refuse = (message: DesktopBound): void =>
    sendError(message.id, new Error(`Not connected: ${message.method}`))
  const unpark = (leaving: DesktopBound[]): void => {
    parked = parked.filter((message) => !leaving.includes(message))
    leaving.forEach((message) => lost.delete(message))
  }
  const refuseLost = (): void => {
    const refused = [...lost]
    unpark(refused)
    refused.forEach(refuse)
  }
  return {
    snapshot: (client, state) => {
      const read = readBridgeConnectionSnapshot(client, state)
      return read.state === 'connected' && !open() ? { ...read, state: 'handshaking' } : read
    },
    // status.get is how the page learns the verdict.
    admit: (message) => {
      const cancelled =
        message.type === 'cancel' ? parked.filter((held) => held.id === message.id) : []
      if (cancelled.length > 0) {
        unpark(cancelled)
        return false
      }
      if (
        !isDesktopBound(message) ||
        passes() ||
        message.method === 'status.get' ||
        isPhoneOnlyNativeVerb(message.method) ||
        !browserViewWaitsFor(message, parked) ||
        bypassesVerdict(message)
      ) {
        return true
      }
      const offline = failsOffline(message) && !isConnected()
      if (offline && bypassesSettled()) {
        refuse(message)
      } else if (parked.length >= bridgePendingRequestCap(false)) {
        sendError(message.id, new BridgeCapExceededError('handshaking'))
      } else {
        parked.push(message)
        if (offline) {
          lost.add(message)
        }
      }
      return false
    },
    holdReplay: (id, resend) => {
      if (passes()) {
        return false
      }
      replays.set(id, resend)
      return true
    },
    publish: (resendInit, dispatch) => {
      if (openAtInit !== open()) {
        resendInit()
      }
      // Streams the page already held resume before anything it sent while it waited.
      if (open()) {
        const resends = [...replays.values()]
        replays.clear()
        resends.forEach((resend) => resend())
        take().forEach(dispatch)
      }
    },
    connectionLost: () => {
      parked.filter(failsOffline).forEach((message) => lost.add(message))
      if (bypassesSettled()) {
        refuseLost()
      }
    },
    releaseBypassing: (dispatch) => {
      const leaving = parked.filter(bypassesVerdict)
      unpark(leaving)
      leaving.forEach(dispatch)
      refuseLost()
    },
    settle: (notify) => {
      replays.clear()
      lost.clear()
      for (const message of take()) {
        if (notify) {
          sendError(message.id, new BridgeHostDisposedError())
        }
      }
    },
    noteInit: () => {
      openAtInit = open()
    }
  }
}
