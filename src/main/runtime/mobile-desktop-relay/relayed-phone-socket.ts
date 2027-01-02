import { RemoteRuntimeClientError } from '#shared/remote-runtime/remote-runtime-client-error'
import { openRemoteRuntimePassthroughSocket } from '#shared/remote-runtime/remote-runtime-passthrough-socket'
import { pairedRuntimeConnectionFromOffer } from '#shared/remote-runtime/pairing/paired-runtime-connection'
import { relayedLinkCapabilities } from './relayed-phone-frames'
import { relayedHostBinary } from './relayed-binary-lanes'
import {
  relayedClientAudience,
  relayedPhoneKey,
  unavailable,
  type RelayLink,
  type OpenedRelayLink
} from './mobile-desktop-relay-link'
import type { MobileDesktopRelayHost } from './mobile-desktop-relay-hosts'
import { RelayedAccessRefusal } from './relayed-access-refusal'

export async function openRelayedPhoneSocket(
  link: RelayLink,
  host: MobileDesktopRelayHost,
  grant: { token: string; deviceId: string },
  grants: { refused: Set<string> },
  isCurrent: () => boolean,
  endLink: (error: RemoteRuntimeClientError | null) => void
): Promise<OpenedRelayLink> {
  try {
    const socket = await openRemoteRuntimePassthroughSocket(
      {
        ...pairedRuntimeConnectionFromOffer(host.pairing),
        credential: { kind: 'token', deviceToken: grant.token },
        pairedDeviceId: grant.deviceId
      },
      relayedLinkCapabilities(link.phone.clientCapabilities(), link.phone.delegatedScope),
      {
        onText: (plaintext) => {
          const reply = link.replies.text(plaintext)
          if (reply !== null) {
            link.phone.reply(reply.frame, reply.method)
          }
        },
        onBinary: (bytes) => {
          const frame = relayedHostBinary(link, bytes)
          if (frame) {
            link.phone.sendBinary(frame)
          }
        },
        onClose: (error) => endLink(error)
      },
      { timeoutMs: link.setup.remaining(), signal: link.abortController.signal }
    )
    if (!isCurrent()) {
      socket.close()
      throw unavailable('The relayed request was cancelled.')
    }
    return { socket, hostToken: grant.token, host }
  } catch (error) {
    if (error instanceof RemoteRuntimeClientError && error.code === 'unauthorized') {
      // Retrying revoked tokens would repeatedly raise the host unpaired-device prompt.
      grants.refused.add(relayedPhoneKey(link.phone))
      throw relayedClientAudience(link.phone) === 'computer'
        ? new RelayedAccessRefusal('The server revoked this computer.')
        : unavailable('The server revoked this phone.')
    }
    throw error
  }
}
