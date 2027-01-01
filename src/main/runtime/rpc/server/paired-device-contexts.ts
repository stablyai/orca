import type { WebSocket } from 'ws'
import type { DeviceSelfRpcContext, RpcContext } from '../core'
import type { RpcDispatchStreamingOptions } from '../dispatch/dispatcher-stream-options'
import type { AuthenticatedMobileSocket } from '../mobile/mobile-socket-wiring'
import type { ClientSockets } from './client-sockets'
import type { LiveTransports } from './live-transports'
import type { PairedServerRelay } from './paired-server-relay'
import type { AccountPhoneSessions } from './pairing/account-phone-sessions'
import type { DeclaredDesktopClients } from './pairing/declared-desktop-clients'
import { delegatedDevicesContext } from './pairing/delegated-devices-context'
import { mayMintDelegatedDevices } from './pairing/delegated-mobile-devices'
import {
  createDelegatedPhoneServerOffer,
  createPairedDesktopMobileOffer,
  listPairedDesktopMobileDevices,
  revokePairedDesktopMobileDevice,
  type ChainedOfferServer
} from './pairing/delegated-phone-server-offers'
import type { DelegatedPhoneSync } from './pairing/delegated-phone-sync'
import { isHeldByOneClient, type DeviceEntry } from './pairing/device-entry'
import type { HostPairingIdentity } from './pairing/host-pairing-identity'
import { createPairingDirectEndpointsReader } from './pairing/network/pairing-direct-endpoints'
import type { PairedDeviceAdmin } from './pairing/paired-device-admin'
import type { PairingNotices } from './pairing/pairing-notices'
import { registerSocketDeviceKey } from './runtime-rpc-device-key-registration'
import { exchangeSocketPairingTicket } from './runtime-rpc-pairing-ticket-exchange'
import { effectiveStagedReplyCapabilities } from './runtime-rpc-staged-replies'

export type PairedDeviceContext = Pick<
  RpcDispatchStreamingOptions,
  | 'pairedDeviceHeldByOneClient'
  | 'pairedDeviceSince'
  | 'updateClientCapabilities'
  | 'deviceSelf'
  | 'renewPhonePass'
  | 'mobileRelayHosts'
  | 'peerDesktops'
  | 'delegatedMobileDevices'
  | 'delegatedPhoneServerOffers'
  | 'pairedDesktopMobileOffers'
  | 'pairingDirectEndpoints'
>

type PairedDeviceContextsHost = {
  identity: Pick<HostPairingIdentity, 'deviceRegistry'>
  desktopClients: Pick<
    DeclaredDesktopClients,
    'accountOf' | 'declare' | 'declareAccount' | 'instanceOf' | 'peers'
  >
  notices: Pick<PairingNotices, 'pairedDevicesChanged'>
  accountPhones: Pick<AccountPhoneSessions, 'renew'>
  serverRelay: Pick<PairedServerRelay, 'hostCatalog'>
  delegatedPhones: Pick<DelegatedPhoneSync, 'sync'>
  sockets: Pick<ClientSockets, 'connectionIdOf'>
  transports: Pick<LiveTransports, 'webSocketEndpoint'>
  pairedDevices: Pick<PairedDeviceAdmin, 'readSaved'>
  removeDevices: (devices: readonly DeviceEntry[]) => boolean
  offers: ChainedOfferServer
}

/** What a full pairing's call may do beyond a teammate's: its own credential, phones and peers. */
export class PairedDeviceContexts {
  private readonly readPairingDirectEndpoints = createPairingDirectEndpointsReader(() =>
    this.host.transports.webSocketEndpoint()
  )

  constructor(private readonly host: PairedDeviceContextsHost) {}

  /** What only a full pairing gets: its own credential and account, its phones, its peers. */
  contextFor(
    device: DeviceEntry,
    authenticatedSocket: AuthenticatedMobileSocket | undefined,
    ws: WebSocket | undefined
  ): PairedDeviceContext {
    return {
      pairedDeviceHeldByOneClient: authenticatedSocket !== undefined && isHeldByOneClient(device),
      // A phone that moved to a device key got a new row then; the one it came from has the real date.
      pairedDeviceSince: () =>
        (device.forkedFrom === undefined
          ? undefined
          : this.host.identity.deviceRegistry?.getDevice(device.forkedFrom)?.pairedAt) ??
        device.pairedAt,
      updateClientCapabilities:
        authenticatedSocket && device.scope === 'mobile'
          ? (next) => {
              authenticatedSocket.clientCapabilities =
                effectiveStagedReplyCapabilities(next, device.parentDeviceId !== undefined) ?? next
            }
          : undefined,
      deviceSelf:
        authenticatedSocket && this.host.identity.deviceRegistry
          ? {
              isCurrentPhoneKey: () => {
                const current = this.host.identity.deviceRegistry?.resolveAuthenticatedPrincipal(
                  authenticatedSocket.device
                )
                return (
                  current?.scope === 'mobile' &&
                  current.credentialKind === 'device-key' &&
                  current.deviceId === device.deviceId &&
                  isHeldByOneClient(current)
                )
              },
              registerDeviceKey: (params) =>
                registerSocketDeviceKey(
                  this.host.identity.deviceRegistry!,
                  authenticatedSocket,
                  params,
                  () => this.host.notices.pairedDevicesChanged()
                ),
              exchangePairingTicket: (params) =>
                exchangeSocketPairingTicket(
                  this.host.identity.deviceRegistry!,
                  authenticatedSocket,
                  params
                ),
              ...this.desktopAccountSelf(device, authenticatedSocket.connectionId)
            }
          : undefined,
      renewPhonePass: authenticatedSocket
        ? (token) => this.host.accountPhones.renew(device.accountPhone, token)
        : undefined,
      pairingDirectEndpoints:
        authenticatedSocket && device.scope === 'mobile'
          ? this.readPairingDirectEndpoints
          : undefined,
      mobileRelayHosts: this.host.serverRelay.hostCatalog ?? undefined,
      // Only an authenticated desktop socket can say which installation it is.
      peerDesktops:
        device.scope === 'runtime' && authenticatedSocket
          ? {
              list: (clientInstanceId) =>
                this.host.desktopClients.peers(
                  { connectionId: authenticatedSocket.connectionId, clientInstanceId },
                  (deviceId) => this.host.identity.deviceRegistry?.getDevice(deviceId) ?? null
                ),
              declare: (clientInstanceId) =>
                this.host.desktopClients.declare(
                  authenticatedSocket.connectionId,
                  device.deviceId,
                  clientInstanceId
                )
            }
          : undefined,
      delegatedMobileDevices: delegatedDevicesContext(device, authenticatedSocket, (phones, id) =>
        this.host.delegatedPhones.sync(device.deviceId, phones, {
          connectionId: ws ? this.host.sockets.connectionIdOf(ws) : undefined,
          clientInstanceId: id
        })
      ),
      delegatedPhoneServerOffers: this.delegatedPhoneServerOffers(device),
      pairedDesktopMobileOffers: this.pairedDesktopMobileOffers(device, authenticatedSocket)
    }
  }

  /** A desktop socket's account claim: on its row (Slack naming) and the socket (who typed what). */
  private desktopAccountSelf(
    device: Pick<DeviceEntry, 'deviceId' | 'scope'>,
    connectionId: string
  ): Pick<DeviceSelfRpcContext, 'declareOrcaAccount' | 'orcaAccount' | 'clientInstanceId'> {
    return {
      declareOrcaAccount: (account, clientInstanceId) => {
        this.host.identity.deviceRegistry?.setOrcaAccount(device.deviceId, account)
        if (device.scope === 'runtime') {
          this.host.desktopClients.declareAccount(connectionId, {
            deviceId: device.deviceId,
            account,
            ...(clientInstanceId ? { clientInstanceId } : {})
          })
        }
      },
      orcaAccount: () => this.host.desktopClients.accountOf(connectionId),
      clientInstanceId: () => this.host.desktopClients.instanceOf(connectionId)
    }
  }

  private delegatedPhoneServerOffers(
    device: DeviceEntry
  ): RpcContext['delegatedPhoneServerOffers'] {
    // Only a phone a paired desktop relays here; its own pairings chain to that row.
    if (device.scope !== 'mobile' || !device.parentDeviceId) {
      return undefined
    }
    return { create: (params) => createDelegatedPhoneServerOffer(this.host.offers, device, params) }
  }

  private pairedDesktopMobileOffers(
    device: DeviceEntry,
    authenticatedSocket: AuthenticatedMobileSocket | undefined
  ): RpcContext['pairedDesktopMobileOffers'] {
    // A top-level runtime pairing, a browser's included: the phone's scope is narrower than the
    // caller's and goes when the caller is revoked. Never a phone, session-only key or relayed child.
    if (!mayMintDelegatedDevices(device)) {
      return undefined
    }
    const originClientInstanceId = authenticatedSocket
      ? this.host.desktopClients.instanceOf(authenticatedSocket.connectionId)
      : undefined
    return {
      create: (params) =>
        createPairedDesktopMobileOffer(
          this.host.offers,
          device,
          params,
          undefined,
          originClientInstanceId
        ),
      listMobile: () =>
        listPairedDesktopMobileDevices(this.host.pairedDevices.readSaved(), device.deviceId),
      revokeMobile: (deviceId) =>
        revokePairedDesktopMobileDevice(
          this.host.pairedDevices.readSaved(),
          device.deviceId,
          deviceId,
          (d) => this.host.removeDevices([d])
        )
    }
  }
}
