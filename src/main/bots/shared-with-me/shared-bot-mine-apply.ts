// The cloud's list of shares, applied to what this computer keeps. A share offered to this account
// waits for its Accept: until then nothing of it is kept here (no entry, no device keys), so nothing
// pairs. A share this account declined is kept as declined and never offered again.
import { isDeepStrictEqual } from 'node:util'
import type { Bot } from '../../../shared/bot-types'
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

/** This computer's own agents, and the pairing key its hello gives Orca Cloud (null before it has one). */
export type OwnAgentHost = { bots: readonly Pick<Bot, 'id' | 'shares'>[]; hostKey: string | null }

/** Whether this computer itself runs the listed share's agent, as when its owner shared it with their
 *  own account. The key tells apart another computer that has an agent with the same id. */
export function runsHere(own: OwnAgentHost, share: MineShare): boolean {
  return own.bots.some((bot) =>
    share.hostKey && own.hostKey
      ? bot.id === share.botId && share.hostKey === own.hostKey
      : bot.shares?.some(({ shareId }) => shareId === share.shareId)
  )
}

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
  },
  shares: readonly MineShare[],
  read: number
): SharedBotHostEntry[] {
  const { store, held } = deps
  held.applyMine(shares, read)
  const listed = new Set(shares.map((share) => share.shareId))
  const gone = store.list().filter((entry) => !listed.has(entry.shareId))
  gone.forEach((entry) => deps.closeLink(entry.shareId))
  const goneUnread = store.unreadShareIds().filter((shareId) => !listed.has(shareId))
  const remove = new Set([...gone.map((entry) => entry.shareId), ...goneUnread])
  const changed = new Map<string, SharedBotHostEntry>()
  const order = new Set<string>()
  // Pure loop: nothing here writes to the store, so the batch commits one snapshot.
  for (const share of shares.filter((candidate) => kept(store, candidate))) {
    order.delete(share.shareId)
    order.add(share.shareId)
    const existing = changed.get(share.shareId) ?? store.get(share.shareId)
    const entry = existing ?? newSharedBotHostEntry(share)
    const { hostKey: _hostKey, ...rest } = entry
    const offer = pinnedSharedBotOffer(entry, share)
    const hostKey = sharedBotHostKey({ offer, hostKey: share.hostKey })
    const next: SharedBotHostEntry = {
      ...rest,
      botName: share.botName,
      ownerName: share.ownerName,
      ...(hostKey ? { hostKey } : {}),
      ...(offer ? { offer } : {}),
      held: held.settle(entry.held, read)
    }
    if (!existing || !isDeepStrictEqual(existing, next)) {
      changed.set(share.shareId, next)
    }
  }
  store.update({ remove, put: [...changed.values()], order: [...order] })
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

/** Saves this viewer's sidebar order for a shared agent locally; returns null when unknown. */
export function setSharedBotHostSidebarOrder(
  store: SharedBotHostStore,
  environmentId: string,
  sidebarOrder: number
): 'unchanged' | 'changed' | null {
  const entry = store.list().find((other) => other.environmentId === environmentId)
  if (!entry) {
    return null
  }
  if (entry.sidebarOrder === sidebarOrder) {
    return 'unchanged'
  }
  store.put({ ...entry, sidebarOrder })
  return 'changed'
}
