// A kept share as the paired path reaches its host (shared-host-keys.ts): its device key signs in,
// and its entry keeps the Relay invite and resume credential.
import nacl from 'tweetnacl'
import {
  setSharedHosts,
  type SharedHost,
  type SharedHostRegistry
} from '#shared/remote-runtime/pairing/shared-host-keys'
import { teamSharingOn } from '../team-share/team-sharing-switch'
import { type SharedBotHostEntry, SharedBotHostStore } from './shared-bot-host-store'
import { nextPairingStep } from './shared-bot-pairing'
import { teammateViewKeyOf } from '#shared/workspace/identity/teammate-view-owner-name'
import { parsePersonWorkspaceKey } from '#shared/workspace/identity/person-workspace-key'
import { parseSharedFolderWorkspaceId } from '#shared/workspace/identity/shared-folder-workspace-id'
import { pairedTeammateViewHost } from '#shared/remote-runtime/pairing/paired-teammate-views'

/** Null before the host's offer: until then there is nothing to dial or sign in to. */
export function sharedHostOfEntry(
  store: SharedBotHostStore,
  entry: SharedBotHostEntry
): SharedHost | null {
  const { offer, shareId } = entry
  if (!offer) {
    return null
  }
  const secretKey = Buffer.from(entry.deviceKey.secretKeyB64, 'base64')
  return {
    name: entry.botName,
    ownerName: entry.ownerName,
    offer,
    credential: {
      kind: 'device-key',
      deviceId: offer.deviceId,
      sign: async (message) => nacl.sign.detached(message, secretKey)
    },
    relay: {
      entry: () => store.get(shareId),
      noteRenewed: (at) => store.noteRenewed(shareId, at),
      // Only the link's own fields change here; the rest of the entry is read fresh.
      save: (next) => {
        const current = store.get(shareId)
        if (current) {
          store.put({
            ...current,
            refusedInvite: next.refusedInvite,
            pendingResume: next.pendingResume,
            resume: next.resume
          })
        }
      }
    }
  }
}

/** A view of another teammate's workspace on an agent shared with this computer
 *  (`teammateViewOwner`): that agent's host, its connection naming whom it views. */
function sharedHostViewOf(store: SharedBotHostStore, environmentId: string): SharedHost | null {
  const key = teammateViewKeyOf(environmentId)
  const ref = key ? parsePersonWorkspaceKey(key) : null
  if (!ref) {
    return null
  }
  const scoped = parseSharedFolderWorkspaceId(ref.folderWorkspaceId)
  // A paired server's own teammate view (bound on a raw folder id) stays on the paired server.
  if (!scoped && pairedTeammateViewHost(environmentId)) {
    return null
  }
  const entry = store
    .readable()
    .find((kept) => (scoped ? kept.shareId === scoped.shareId : kept.botId === ref.botId))
  const host = entry && sharedHostOfEntry(store, entry)
  return host
    ? { ...host, credential: { ...host.credential, teammateView: { accountId: ref.accountId } } }
    : null
}

/** As the Relay opener reads it: a resume credential, one whose install may have committed, or an
 *  unspent invite. Whether the host is online never decides it. */
export function hasRelayCredential(entry: SharedBotHostEntry | undefined, now: number): boolean {
  return (
    !!entry &&
    (entry.pendingResume !== undefined ||
      nextPairingStep(entry, { hostOnline: false }, now).kind === 'connect')
  )
}

export function installKeptSharedHosts(userDataPath: string): void {
  const kept = new SharedBotHostStore(userDataPath, undefined, 'preserve')
  const loaded = kept.load()
  setSharedHosts(
    keptSharedHostRegistry(
      kept,
      () => kept.list(),
      () => loaded,
      teamSharingOn
    )
  )
}

/** The kept shares as the paired path reads them: those `listed` still, once `ready` loaded them. */
export function keptSharedHostRegistry(
  store: SharedBotHostStore,
  listed: (among?: readonly SharedBotHostEntry[]) => readonly SharedBotHostEntry[],
  ready: () => Promise<void>,
  /** Off, no kept share is reached (`teamSharingOn`). */
  on: () => boolean = () => true
): SharedHostRegistry {
  return {
    host: (environmentId) => {
      if (!on()) {
        return null
      }
      const named = (kept: SharedBotHostEntry): boolean => kept.environmentId === environmentId
      // Checks only this id's share: a full list asks here once per share.
      const entry = listed(store.list().filter(named)).find(named)
      return entry ? sharedHostOfEntry(store, entry) : sharedHostViewOf(store, environmentId)
    },
    // Those whose host has made its offer, as `host` answers them; none while off.
    environmentIds: () =>
      on() ? listed().flatMap((entry) => (entry.offer ? [entry.environmentId] : [])) : [],
    // Off or hidden, the kept ones still count as kept, so their saved state survives, and every other
    // removed host is cleaned up as for anyone with no shares at all.
    keptEnvironmentIds: () =>
      store.readEveryShare() ? store.list().map((entry) => entry.environmentId) : null,
    ready
  }
}
