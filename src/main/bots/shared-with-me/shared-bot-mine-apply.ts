// The cloud's list of shares, applied to what this computer keeps. A share offered to this account
// waits for its Accept: until then nothing of it is kept here (no entry, no device keys), so nothing
// pairs. A share this account declined is kept as declined and never offered again.
import { botShareUsable } from '../../../shared/bots/bot-team-shares'
import type { SharedBotRequestView } from '../../../shared/bots/shared-bot-hosts'
import type { SharedBotHeldSends } from './shared-bot-held-sends'
import {
  newSharedBotHostEntry,
  sharedBotHostKey,
  type SharedBotHostEntry,
  type SharedBotHostStore
} from './shared-bot-host-store'
import { pinnedSharedBotOffer, type MineShare } from './shared-bot-pairing'

/** Whether this account hasn't declined the share here (`botShareUsable`, as the owner's host asks). */
export function usableHere(
  store: SharedBotHostStore,
  shareId: string,
  accountId?: string
): boolean {
  return botShareUsable(store.answer(shareId, accountId))
}

/** Whether this computer keeps (and pairs) a listed share: never once declined; else accepted here
 *  before, or by this account on another of its devices (the cloud says one reaches it). */
function kept(store: SharedBotHostStore, share: MineShare, accountId?: string): boolean {
  return (
    !store.hasUnread(share.shareId, accountId) &&
    usableHere(store, share.shareId, accountId) &&
    (store.get(share.shareId, accountId) !== undefined || share.state === 'ready')
  )
}

/** The shares that wait for this account's Accept or Decline. */
export function sharedBotRequests(
  store: SharedBotHostStore,
  shares: ReadonlyMap<string, MineShare> | null
): SharedBotRequestView[] {
  return (
    [...(shares?.values() ?? [])]
      // One another build keeps here is that build's to answer, never offered again with new keys.
      .filter(
        (share) =>
          !kept(store, share) && !store.hasUnread(share.shareId) && usableHere(store, share.shareId)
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
    /** Account whose rows this list belongs to; defaults to the store's active account. */
    accountId?: string
  },
  shares: readonly MineShare[],
  read: number
): SharedBotHostEntry[] {
  const { store, held, accountId } = deps
  held.applyMine(shares)
  const listed = new Set(shares.map((share) => share.shareId))
  const gone = store.list(accountId).filter((entry) => !listed.has(entry.shareId))
  gone.forEach((entry) => deps.closeLink(entry.shareId))
  const goneUnread = store.unreadShareIds(accountId).filter((shareId) => !listed.has(shareId))
  store.remove(new Set([...gone.map((entry) => entry.shareId), ...goneUnread]), accountId)
  for (const share of shares.filter((candidate) => kept(store, candidate, accountId))) {
    const entry = store.get(share.shareId, accountId) ?? newSharedBotHostEntry(share)
    const { hostKey: _hostKey, ...rest } = entry
    const offer = pinnedSharedBotOffer(entry, share)
    const hostKey = sharedBotHostKey({ offer, hostKey: share.hostKey })
    store.put({
      ...rest,
      ...(accountId ? { accountId } : {}),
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

/** Keeps an offered share in the store if it can be accepted now; false otherwise. */
export function acceptSharedBotInStore(
  store: SharedBotHostStore,
  shares: ReadonlyMap<string, MineShare> | null,
  shareId: string,
  now: number
): boolean {
  const share = shares?.get(shareId)
  // Declined here, it stays declined: the cloud may list it until it hears, or never (an older cloud).
  // Another build's entry for it (or a file this build can't read) is that build's to answer.
  if (!share || !usableHere(store, shareId) || store.hasUnread(shareId)) {
    return false
  }
  store.put(store.get(shareId) ?? { ...newSharedBotHostEntry(share), placedAt: now })
  return true
}

/** Records a decline for an offered share in the store; false when it cannot be declined now. */
export function declineSharedBotInStore(
  store: SharedBotHostStore,
  shares: ReadonlyMap<string, MineShare> | null,
  shareId: string,
  now: number
): boolean {
  if (!shares?.has(shareId) || store.get(shareId) || store.hasUnread(shareId)) {
    return false
  }
  store.decline(shareId, now)
  return true
}
