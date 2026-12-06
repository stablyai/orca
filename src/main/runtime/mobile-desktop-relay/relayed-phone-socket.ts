import { randomUUID } from 'node:crypto'
import { RemoteRuntimeClientError } from '../../../shared/remote-runtime/remote-runtime-client-error'
import { openRemoteRuntimePassthroughSocket } from '../../../shared/remote-runtime/remote-runtime-passthrough-socket'
import { pairedRuntimeConnectionFromOffer } from '../../../shared/remote-runtime/pairing/paired-runtime-connection'
import {
  declareRelayedPhoneCapabilities,
  relayedPhoneCapabilities,
  rewriteRelayedPhoneRequest
} from './relayed-phone-frames'
import { relayedHostBinary } from './relayed-binary-lanes'
import {
  failure,
  relayedPhoneKey,
  unavailable,
  type RelayLink,
  type OpenedRelayLink
} from './mobile-desktop-relay-link'
import type { MobileDesktopRelayHost } from './mobile-desktop-relay-hosts'
import { createMobileE2EEOutboundMemoryBudget } from '../rpc/mobile/e2ee/mobile-e2ee-outbound-memory-budget'

const relayOutboundMemory = createMobileE2EEOutboundMemoryBudget()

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
      relayedPhoneCapabilities(
        link.phone.clientCapabilities(),
        link.phone.delegatedScope !== 'runtime'
      ),
      {
        onText: (plaintext) => {
          const frame = link.replies.text(plaintext)
          if (frame !== null) {
            link.phone.reply(frame)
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
      { timeoutMs: link.setup.remaining(), outboundMemoryBudget: relayOutboundMemory }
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
      throw unavailable('The server revoked this link.phone.')
    }
    throw error
  }
}

/** The phone already has the desktop reply for its original capability update. */
export function forwardRelayedClientCapabilities(
  link: RelayLink,
  frame: string,
  isCurrent: () => boolean,
  endLink: (error: RemoteRuntimeClientError) => void
): void {
  const id = `relay-capabilities:${randomUUID()}`
  link.replies.noteForwarded(id, { swallowReplies: true })
  link.opened.then(
    ({ socket, hostToken }) => {
      if (
        isCurrent() &&
        !socket.send(
          declareRelayedPhoneCapabilities(
            rewriteRelayedPhoneRequest(frame, link.phone.deviceToken, hostToken, id)
          )
        )
      ) {
        endLink(unavailable('The server connection could not take the request.'))
      }
    },
    () => {}
  )
}

export function closeRelayedPhoneLink(
  link: RelayLink,
  error: RemoteRuntimeClientError | null
): void {
  link.pendingGenerations.abortAll()
  link.abortController.abort()
  link.opened.then(
    ({ socket }) => socket.close(),
    () => {}
  )
  const openRequestIds = link.replies.takeOpenRequestIds()
  if (error) {
    for (const id of openRequestIds) {
      link.phone.reply(failure(id, error.code, error.message))
    }
  }
}
