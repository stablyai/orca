// A kept share as the paired path reaches its host (shared-host-keys.ts): its device key signs in,
// and its entry keeps the Relay invite and resume credential.
import nacl from 'tweetnacl'
import type {
  SharedHost,
  SharedHostRegistry
} from '../../../shared/remote-runtime/pairing/shared-host-keys'
import type { SharedBotHostEntry, SharedBotHostStore } from './shared-bot-host-store'
import { nextPairingStep } from './shared-bot-pairing'
import { teammateViewKeyOf } from '../../../shared/workspace/identity/teammate-view-owner-name'
import { parsePersonWorkspaceKey } from '../../../shared/workspace/identity/person-workspace-key'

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
function sharedHostViewOf(
  store: SharedBotHostStore,
  listed: readonly SharedBotHostEntry[],
  environmentId: string
): SharedHost | null {
  const key = teammateViewKeyOf(environmentId)
  const ref = key ? parsePersonWorkspaceKey(key) : null
  const entry = ref ? listed.find((kept) => kept.botId === ref.botId) : undefined
  const host = entry && sharedHostOfEntry(store, entry)
  return host && ref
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

/** The kept shares as the paired path reads them: those `listed` still, once `ready` loaded them. */
export function keptSharedHostRegistry(
  store: SharedBotHostStore,
  listed: () => readonly SharedBotHostEntry[],
  ready: () => Promise<void>,
  /** Off, no kept share is reached (`teamSharingOn`). */
  on: () => boolean = () => true,
  /** With those hidden behind a server paired here: still reached (for phones), and still kept. */
  active: () => readonly SharedBotHostEntry[] = listed
): SharedHostRegistry {
  return {
    host: (environmentId) => {
      if (!on()) {
        return null
      }
      const entry = store.list().find((kept) => kept.environmentId === environmentId)
      return entry
        ? sharedHostOfEntry(store, entry)
        : sharedHostViewOf(store, listed(), environmentId)
    },
    // Those whose host has made its offer, as `host` answers them; none while off.
    environmentIds: () =>
      on() ? listed().flatMap((entry) => (entry.offer ? [entry.environmentId] : [])) : [],
    // Off, the kept ones still count as kept, so their saved state survives, and every other
    // removed host is cleaned up as for anyone with no shares at all.
    keptEnvironmentIds: () =>
      store.readEveryShare()
        ? (on() ? active() : store.list()).map((entry) => entry.environmentId)
        : null,
    ready
  }
}
