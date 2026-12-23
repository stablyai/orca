import type { RemotePairDeepLinkPayload } from '../../shared/remote-runtime/pairing/pairing-deep-link'

/** A remote pairing link main holds for the main window until it asks. */
export type RemotePairLinkEventApi = {
  onRemotePairPending: (callback: () => void) => () => void
  consumePendingRemotePair: () => Promise<RemotePairDeepLinkPayload | null>
}
