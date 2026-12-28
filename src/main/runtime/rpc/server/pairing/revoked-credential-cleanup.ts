import {
  RelayRevokeOutbox,
  type RelayDeviceBinding,
  type RelayRevokeOutboxItem
} from '../../../mobile-cloud-relay/pairing/relay-revoke-outbox'
import { PushUnregisterOutbox } from '../../../push/push-unregister-outbox'
import type { RelayPairingLink } from './relay-pairing-link'

/** What a removed device leaves in Orca Cloud: queued on disk here until the cloud drops it. */
export class RevokedCredentialCleanup {
  readonly relayRevokes: RelayRevokeOutbox
  readonly pushUnregisters: PushUnregisterOutbox
  private onPushUnregisterQueued?: () => void

  constructor(
    userDataPath: string,
    private readonly relayPairing: Pick<RelayPairingLink, 'revokeQueued'>
  ) {
    this.relayRevokes = new RelayRevokeOutbox(userDataPath)
    this.pushUnregisters = new PushUnregisterOutbox(userDataPath)
  }

  setOnPushUnregisterQueued(callback: (() => void) | null): void {
    this.onPushUnregisterQueued = callback ?? undefined
  }

  /** Best-effort: a failed enqueue must never block the revoke the user asked for. */
  queuePushUnregister(deviceId: string, registrationId: string | undefined): void {
    if (!registrationId) {
      return
    }
    try {
      this.pushUnregisters.enqueue({ registrationId, deviceId })
      this.onPushUnregisterQueued?.()
    } catch (error) {
      console.error('[runtime] Failed to persist a push token cleanup:', error)
    }
  }

  /** False when the revoke could not be saved. */
  readonly queueRelayRevoke = (binding: RelayDeviceBinding): boolean => {
    let item: RelayRevokeOutboxItem
    try {
      item = this.relayRevokes.enqueue(binding)
    } catch (error) {
      console.error('[runtime] Failed to persist Relay device cleanup:', error)
      return false
    }
    try {
      this.relayPairing.revokeQueued(item)
    } catch (error) {
      console.warn('[runtime] Failed to notify Relay cleanup worker:', error)
    }
    return true
  }
}
