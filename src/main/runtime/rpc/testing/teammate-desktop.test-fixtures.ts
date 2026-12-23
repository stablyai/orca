// One teammate's Orca, as it opens the agents shared with it from the host behind a stand-in cell.
import nacl from 'tweetnacl'
import { SharedHostLinks } from '../../../../shared/remote-runtime/control/shared-host-links'
import type { AuthenticatedRuntimeChannel } from '../../../../shared/remote-runtime/control/remote-runtime-authenticated-channel'
import { RemoteRuntimeSharedControlConnection } from '../../../../shared/remote-runtime/control/remote-runtime-shared-control-connection'
import type { PairedRuntimeConnection } from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { runtimeRelayEndpoint } from '../../../../shared/remote-runtime/pairing/runtime-relay-endpoint'
import { NODE_RELAY_CLIENT_PLATFORM } from '../../../../shared/remote-runtime/relay/client/node/node-relay-client-platform'
import type { SharedHostLinkEntry } from '../../../../shared/remote-runtime/relay/client/shared-host-relay-link'
import {
  relayControlChannelOpener,
  relayDialing
} from '../../../ipc/runtime-environments/connections/runtime-environment-relay-link'
import type {
  startShareHostBehindCappedCell,
  TestShare
} from './share-host-behind-capped-cell.test-fixtures'

export type ShareHost = Awaited<ReturnType<typeof startShareHostBehindCappedCell>>
export type OpenedShare = {
  live: Promise<true | number | string>
  channel: AuthenticatedRuntimeChannel | null
  closed: () => number | string | null
  answers: () => string[]
}

/** Its shares of the host, each opened as its own control connection would. */
export function teammateDesktop(host: ShareHost, cleanups: (() => Promise<void> | void)[]) {
  const links = new SharedHostLinks({ on: () => true })
  const platform = {
    ...NODE_RELAY_CLIENT_PLATFORM,
    createSocket: (
      url: string,
      events: Parameters<typeof NODE_RELAY_CLIENT_PLATFORM.createSocket>[1]
    ) =>
      NODE_RELAY_CLIENT_PLATFORM.createSocket(url.replace(/^wss:\/\/[^/]+/, host.cell.url), events)
  }
  const shareLink = (share: TestShare, signAs: TestShare = share) => {
    const offer = {
      v: 1 as const,
      relay: { ...host.relay, inviteToken: share.inviteToken, inviteExpiresAt: 4_102_444_800_000 },
      hostPublicKeyB64: host.hostPublicKeyB64,
      deviceId: share.deviceId,
      botId: share.botId
    }
    let entry: SharedHostLinkEntry = { offer }
    const connection: PairedRuntimeConnection = {
      endpoint: runtimeRelayEndpoint(offer.relay),
      hostPublicKeyB64: host.hostPublicKeyB64,
      pairedDeviceId: signAs.deviceId,
      credential: {
        kind: 'device-key',
        deviceId: signAs.deviceId,
        sign: async (message) => nacl.sign.detached(message, share.key.secretKey)
      }
    }
    const store = { entry: () => entry, save: (next: SharedHostLinkEntry) => void (entry = next) }
    const { memory, member } = relayDialing(connection, store, platform, links)
    const openChannel = relayControlChannelOpener(
      connection,
      () => true,
      memory,
      platform,
      store,
      member
    )!
    const opener = openChannel([])
    const open = (): OpenedShare => {
      let closed: number | string | null = null
      const answers: string[] = []
      let settle: (value: true | number | string) => void = () => {}
      const live = new Promise<true | number | string>((resolve) => (settle = resolve))
      const opened = opener({
        onTransportOpen: () => {},
        onAuthenticating: () => {},
        onAuthenticated: () => settle(true),
        onText: (text) => void answers.push(text),
        onBinary: () => {},
        onAnswer: () => {},
        onClosed: (error, _reason, close) => {
          closed = close?.code ?? error.closeCode ?? error.code
          settle(closed)
        }
      })
      if (!opened.ok) {
        return {
          live: Promise.resolve(opened.error.code),
          channel: null,
          closed: () => opened.error.code,
          answers: () => []
        }
      }
      cleanups.push(() => opened.channel.close())
      return { live, channel: opened.channel, closed: () => closed, answers: () => answers }
    }
    /** The share's real control connection, which dials again by itself. */
    const connect = () => {
      const state: { signIns: number; closes: (number | null)[] } = { signIns: 0, closes: [] }
      const control = new RemoteRuntimeSharedControlConnection(connection, {
        binaryChannels: true,
        openChannel,
        retryNotBeforeMs: () => memory.hostFull.remainingMs(),
        onReady: () => void (state.signIns += 1),
        onSocketClosed: ({ closeCode }) => void state.closes.push(closeCode)
      })
      cleanups.push(() => control.close())
      return { state, control }
    }
    return {
      open,
      connect,
      memory,
      entry: () => entry,
      /** As if its credential was last renewed `ms` ago. */
      ageCredential: (ms: number) => {
        entry = { ...entry, resume: { ...entry.resume!, renewedAt: Date.now() - ms } }
      }
    }
  }
  return { shareLink }
}
