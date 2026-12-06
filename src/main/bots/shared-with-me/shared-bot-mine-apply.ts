// The cloud's list of shares, applied to what this computer keeps. A share offered to this account
// waits for its Accept: until then nothing of it is kept here (no entry, no device keys), so nothing
// pairs. A share this account declined is kept as declined and never offered again.
import { botShareUsable } from '../../../shared/bots/bot-team-shares'
import type { SharedBotRequestView } from '../../../shared/bots/shared-bot-hosts'
import type { SharedBotHostFailures } from './shared-bot-host-failures'
import type { SharedBotHeldSends } from './shared-bot-held-sends'
import type { SharedBotHostLinks } from './shared-bot-host-link'
import {
  newSharedBotHostEntry,
  sharedBotHostKey,
  type SharedBotHostEntry,
  type SharedBotHostStore
} from './shared-bot-host-store'
import type { SharedBotOfferWaits } from './shared-bot-offer-waits'
import { nextPairingStep, pinnedSharedBotOffer, type MineShare } from './shared-bot-pairing'
import type { SharedBotsCloud } from './shared-bots-cloud'
import { hasCanonicalHostKey } from '../../../shared/remote-runtime/host-catalog/runtime-environment-host-key-match'

/** Whether this account hasn't declined the share here (`botShareUsable`, as the owner's host asks). */
export function usableHere(store: SharedBotHostStore, shareId: string): boolean {
  return botShareUsable(store.answer(shareId))
}

/** Whether this computer keeps (and pairs) a listed share: never once declined; else accepted here
 *  before, or by this account on another of its devices (the cloud says one reaches it). */
function kept(store: SharedBotHostStore, share: MineShare): boolean {
  return (
    !store.hasUnread(share.shareId) &&
    usableHere(store, share.shareId) &&
    (store.get(share.shareId) !== undefined || share.state === 'ready')
  )
}

/** The shares that wait for this account's Accept or Decline. */
export function sharedBotRequests(
  store: SharedBotHostStore,
  shares: ReadonlyMap<string, MineShare> | null,
  isSuppressed: (share: MineShare) => boolean = () => false
): SharedBotRequestView[] {
  return (
    [...(shares?.values() ?? [])]
      // One another build keeps here is that build's to answer, never offered again with new keys.
      .filter(
        (share) =>
          !kept(store, share) &&
          !store.hasUnread(share.shareId) &&
          usableHere(store, share.shareId) &&
          !isSuppressed(share)
      )
      .map(({ shareId, botId, botName, ownerName, botPurpose, agentCard }) => ({
        shareId,
        botId,
        botName,
        ownerName,
        ...(botPurpose ? { botPurpose } : {}),
        ...(agentCard ? { agentCard } : {})
      }))
  )
}

/** Applies the list; returns the kept shares it no longer lists, now removed. */
export function applySharedBotMine(
  deps: {
    store: SharedBotHostStore
    held: Pick<SharedBotHeldSends, 'applyMine' | 'settle'>
    closeLink: (shareId: string) => void
  },
  shares: readonly MineShare[],
  read: number
): SharedBotHostEntry[] {
  const { store, held } = deps
  held.applyMine(shares)
  const listed = new Set(shares.map((share) => share.shareId))
  const gone = store.list().filter((entry) => !listed.has(entry.shareId))
  gone.forEach((entry) => deps.closeLink(entry.shareId))
  const goneUnread = store.unreadShareIds().filter((shareId) => !listed.has(shareId))
  store.remove(new Set([...gone.map((entry) => entry.shareId), ...goneUnread]))
  for (const share of shares.filter((candidate) => kept(store, candidate))) {
    const entry = store.get(share.shareId) ?? newSharedBotHostEntry(share)
    const { hostKey: _hostKey, ...rest } = entry
    const offer = pinnedSharedBotOffer(entry, share)
    const hostKey = sharedBotHostKey({ offer, hostKey: share.hostKey })
    store.put({
      ...rest,
      botName: share.botName,
      ownerName: share.ownerName,
      ...(hostKey ? { hostKey } : {}),
      ...(offer ? { offer } : {}),
      held: held.settle(entry.held, read)
    })
  }
  return gone
}

/** The entry as a view names it: the cloud's card and purpose for its picture, while it lists them. */
export function sharedBotCard(entry: SharedBotHostEntry, share: MineShare | undefined) {
  return {
    ...entry,
    ...(share?.agentCard ? { agentCard: share.agentCard } : {}),
    ...(share?.botPurpose ? { botPurpose: share.botPurpose } : {})
  }
}

export function isSharedEntrySuppressedByPairing(
  pairedHostKeys: ReadonlySet<string> | undefined,
  entry: SharedBotHostEntry,
  shares: ReadonlyMap<string, MineShare> | null
): boolean {
  return hasCanonicalHostKey(
    pairedHostKeys,
    sharedBotHostKey(entry) ?? shares?.get(entry.shareId)?.hostKey
  )
}

export function isSharedRequestSuppressedByPairing(
  pairedHostKeys: ReadonlySet<string> | undefined,
  store: SharedBotHostStore,
  share: MineShare
): boolean {
  const entry = store.get(share.shareId)
  return hasCanonicalHostKey(
    pairedHostKeys,
    (entry ? sharedBotHostKey(entry) : undefined) ?? share.hostKey
  )
}

export function activeSharedBots(
  store: SharedBotHostStore,
  shares: ReadonlyMap<string, MineShare> | null
): SharedBotHostEntry[] {
  return store.list().filter((entry) => shares?.has(entry.shareId) ?? true)
}

export function listedSharedBots(
  store: SharedBotHostStore,
  shares: ReadonlyMap<string, MineShare> | null,
  pairedHostKeys: ReadonlySet<string> | undefined
): SharedBotHostEntry[] {
  return activeSharedBots(store, shares).filter(
    (entry) => !isSharedEntrySuppressedByPairing(pairedHostKeys, entry, shares)
  )
}

export async function advanceSharedBotEntry(
  deps: {
    store: SharedBotHostStore
    shares: ReadonlyMap<string, MineShare> | null
    now: () => number
    cloud: () => SharedBotsCloud | null
    offerWaits: SharedBotOfferWaits
    failures?: SharedBotHostFailures
    links: SharedBotHostLinks
    endRemovedPhones: (shareId: string) => Promise<void>
  },
  entry: SharedBotHostEntry
): Promise<void> {
  const share = deps.shares?.get(entry.shareId)
  if (!share) {
    return
  }
  const step = nextPairingStep(entry, share, deps.now())
  if (step.kind === 'accept') {
    const answer = await deps.cloud()?.accept(entry.shareId, {
      v: 1,
      devicePublicKey: entry.deviceKey.publicKeyB64,
      sealKey: entry.sealKey.publicKeyB64
    })
    if (answer?.ok) {
      const current = deps.store.get(entry.shareId)
      if (current) {
        deps.store.put({ ...current, acceptedAt: deps.now() })
        deps.offerWaits.accepted(current)
      }
    }
  } else if (step.kind === 'connect' && (step.credential.kind === 'invite' || share.hostOnline)) {
    const link = await deps.links.forEntry(entry).connect()
    deps.failures?.linked(entry.shareId, link, share.hostOnline)
    await deps.endRemovedPhones(entry.shareId)
  }
}

export function reconcilePairedSharedBots(
  deps: {
    store: SharedBotHostStore
    shares: ReadonlyMap<string, MineShare> | null
    pairedHostKeys: () => ReadonlySet<string> | undefined
    stopped: () => boolean
    retireStatusOwner?: (environmentId: string) => void
    advance: (entry: SharedBotHostEntry) => Promise<void>
    publish: () => void
    refresh: () => Promise<void>
    schedulePace: () => void
  },
  previousPairedHostKeys: ReadonlySet<string> | undefined
): void {
  const current = deps.pairedHostKeys()
  const unparked: SharedBotHostEntry[] = []
  for (const entry of deps.store.list()) {
    const suppressedNow = isSharedEntrySuppressedByPairing(current, entry, deps.shares)
    const suppressedBefore = isSharedEntrySuppressedByPairing(
      previousPairedHostKeys,
      entry,
      deps.shares
    )
    if (suppressedNow && !suppressedBefore) {
      // Drop any renderer status owner so window subscriptions stop while keeping the Relay link for phones.
      deps.retireStatusOwner?.(entry.environmentId)
    } else if (!suppressedNow && suppressedBefore && (deps.shares?.has(entry.shareId) ?? true)) {
      unparked.push(entry)
    }
  }
  deps.publish()
  if (unparked.length === 0) {
    return
  }
  // Run follow-up dials in the background so rapid re-pairing updates pairedHostKeys without waiting.
  if (deps.shares === null) {
    void deps.refresh()
    return
  }
  void Promise.all(unparked.map((entry) => deps.advance(entry))).then(() => {
    if (deps.stopped()) {
      return
    }
    deps.publish()
    if (unparked.some((entry) => deps.shares?.get(entry.shareId)?.hostOnline === false)) {
      void deps.refresh()
    } else {
      deps.schedulePace()
    }
  })
}

export async function acceptSharedBot(
  deps: {
    store: SharedBotHostStore
    shares: ReadonlyMap<string, MineShare> | null
    pairedHostKeys: () => ReadonlySet<string> | undefined
    now: () => number
    refresh: () => Promise<void>
  },
  shareId: string,
  options?: { allowPaired?: boolean }
): Promise<boolean> {
  const share = deps.shares?.get(shareId)
  // Declined here, it stays declined: the cloud may list it until it hears, or never (an older cloud).
  // Another build's entry for it (or a file this build can't read) is that build's to answer.
  if (
    !share ||
    (!options?.allowPaired &&
      isSharedRequestSuppressedByPairing(deps.pairedHostKeys(), deps.store, share)) ||
    !usableHere(deps.store, shareId) ||
    deps.store.hasUnread(shareId)
  ) {
    return false
  }
  deps.store.put(
    deps.store.get(shareId) ?? { ...newSharedBotHostEntry(share), placedAt: deps.now() }
  )
  await deps.refresh()
  return true
}

export async function declineSharedBot(
  deps: {
    store: SharedBotHostStore
    shares: ReadonlyMap<string, MineShare> | null
    now: () => number
    publish: () => void
    cloud: () => SharedBotsCloud | null
  },
  shareId: string
): Promise<boolean> {
  if (!deps.shares?.has(shareId) || deps.store.get(shareId) || deps.store.hasUnread(shareId)) {
    return false
  }
  deps.store.decline(shareId, deps.now())
  deps.publish()
  await deps.cloud()?.decline(shareId)
  return true
}
