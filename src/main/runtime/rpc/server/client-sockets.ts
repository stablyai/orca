import type { WebSocket } from 'ws'
import { sharedHostOneLinkOn } from '../../../bots/team-share/shared-host-one-link-switch'
import { MobileSocketWiring, type AuthenticatedMobileSocket } from '../mobile/mobile-socket-wiring'
import {
  UnpairedDeviceAuthThrottle,
  type UnpairedDeviceAuthNotice
} from '../mobile/unpaired-device-auth-throttle'
import type { RpcBinarySender } from '../transports/rpc-binary-sender'
import type { ClientAdmission } from './client-admission'
import type { ClientSocketEvents } from './client-socket-events'
import type { BotShareDeviceStore } from './pairing/bot-share-device-store'
import type { DeviceRegistry } from './pairing/device-registry'
import type { E2EEKeypair } from './pairing/e2ee-keypair'
import { RuntimeClientConnectionLog } from './runtime-rpc-client-connection-log'

type ClientSocketsHost = {
  admission: Pick<ClientAdmission, 'trackSocketRequest'>
  events: () => Pick<ClientSocketEvents, 'ready' | 'released' | 'deviceLeft'>
  answerText: (
    socket: AuthenticatedMobileSocket,
    plaintext: string,
    reply: (response: string, method?: string) => void,
    sendBinary: RpcBinarySender
  ) => Promise<void>
  receiveBinary: (
    bytes: Uint8Array<ArrayBufferLike>,
    ws: WebSocket,
    socket: AuthenticatedMobileSocket
  ) => void
}

/** The encrypted sockets of phones, paired computers and teammates, direct and over Orca Relay. */
export class ClientSockets {
  private wiring: MobileSocketWiring | null = null
  private connectionLog: RuntimeClientConnectionLog | null = null
  private authFailures: UnpairedDeviceAuthThrottle | null = null
  // Why: only the desktop shell can surface UI; headless serve leaves this unset.
  private onUnpairedDeviceAuthFailure: UnpairedDeviceAuthNotice | null = null

  constructor(private readonly host: ClientSocketsHost) {}

  get current(): MobileSocketWiring | null {
    return this.wiring
  }

  setOnUnpairedDeviceAuthFailure(callback: UnpairedDeviceAuthNotice | null): void {
    this.onUnpairedDeviceAuthFailure = callback
  }

  connectionIdOf(ws: WebSocket): string | undefined {
    return this.wiring?.getConnectionId(ws)
  }

  close(ended: (socket: AuthenticatedMobileSocket) => boolean): void {
    this.wiring?.closeSockets(ended)
  }

  closeLanes(): void {
    this.wiring?.closeLanes()
  }

  terminateDevice(deviceId: string): void {
    this.wiring?.terminateDeviceConnections(deviceId)
  }

  dispose(): void {
    this.wiring?.dispose()
    this.wiring = null
  }

  closeLog(): void {
    this.connectionLog?.close()
    this.connectionLog = null
  }

  // Direct/relay sockets share session wiring captured by brokers; swap transports within it during rebind or relay identity/binary/revocation state is lost.
  ensureWiring(
    deviceRegistry: DeviceRegistry,
    e2eeKeypair: E2EEKeypair,
    botShareDevices: BotShareDeviceStore | null
  ): MobileSocketWiring {
    if (this.wiring) {
      return this.wiring
    }
    // Allow one re-pair notification per session, including across rebinds.
    this.authFailures = new UnpairedDeviceAuthThrottle({
      onTrigger: () => this.onUnpairedDeviceAuthFailure?.()
    })
    const connectionLog = this.startLog()
    const wiring = new MobileSocketWiring({
      deviceRegistry,
      ...(botShareDevices ? { botShareDevices } : {}),
      e2eeKeypair,
      takesLanes: sharedHostOneLinkOn,
      onText: (socket, plaintext, reply, sendBinary) => {
        void this.host.admission.trackSocketRequest(socket, plaintext, reply, () =>
          this.host.answerText(socket, plaintext, reply, sendBinary)
        )
      },
      onBinary: (socket, bytes) => this.host.receiveBinary(bytes, socket.ws, socket),
      onReady: (socket, firstPairedDevice) => {
        connectionLog.record('connected', socket)
        this.host.events().ready(socket, firstPairedDevice)
      },
      onClose: (socket, hasOtherConnections) => {
        if (!socket) {
          return
        }
        this.host.events().released(socket)
        connectionLog.record('disconnected', socket)
        if (!hasOtherConnections) {
          this.host.events().deviceLeft(socket.device)
        }
      },
      // Relay handles authorization upstream; only direct failures prompt local re-pairing.
      onUnpairedDeviceAuthFailure: (metadata) => {
        if (metadata.transport === 'direct') {
          this.authFailures?.recordFailure()
        }
      }
    })
    this.wiring = wiring
    return wiring
  }

  /** One log per socket wiring: a relay close that lands after stop must not touch a later session's counts. */
  private startLog(): RuntimeClientConnectionLog {
    this.connectionLog?.close()
    this.connectionLog = new RuntimeClientConnectionLog()
    return this.connectionLog
  }
}
