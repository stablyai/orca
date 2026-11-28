import type { PublicKnownRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'

/** Which pairing a saved server is; a re-pair under the same ID is a different one. */
export function remoteServerPairingKey(
  environment: Pick<PublicKnownRuntimeEnvironment, 'pairingRevision' | 'pairedDeviceId'>
): string {
  return JSON.stringify([environment.pairingRevision ?? null, environment.pairedDeviceId ?? null])
}

/** A post-update check of one server, as of the moment it began. */
export type RemoteServerUpdateCheck = {
  readonly environmentId: string
  readonly pairingKey: string
  /** How many writes the server's entry had when the check began. */
  readonly sawWrites: number
}

/**
 * Counts writes to each server's update entry (refresh results, update progress, checks, removal)
 * so a post-update check publishes only if nothing wrote that entry after it began: ordering is
 * by observation, not by when responses happen to arrive.
 */
export function createRemoteServerUpdateWriteOrder() {
  const writes = new Map<string, number>()
  const writeCount = (environmentId: string): number => writes.get(environmentId) ?? 0
  return {
    write(environmentId: string): void {
      writes.set(environmentId, writeCount(environmentId) + 1)
    },
    begin(environmentId: string, pairingKey: string): RemoteServerUpdateCheck {
      return { environmentId, pairingKey, sawWrites: writeCount(environmentId) }
    },
    /** True while nothing has written the entry since the check began and the pairing is the same. */
    stillCurrent(check: RemoteServerUpdateCheck, pairingKey: string | null): boolean {
      return writeCount(check.environmentId) === check.sawWrites && pairingKey === check.pairingKey
    }
  }
}
