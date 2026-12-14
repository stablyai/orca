// Passive-wake decision for owner item status writes: suppresses owed mail when Orca would only
// tell the bot to stay silent, while preserving Activity rows and truthful `woke` outcomes.
import {
  isLiveBotItemWorker,
  type BotItemLinkView,
  type BotItemStatus
} from '../../shared/bots/bot-items'
import { linkWords } from './bot-items-input'
import type { BotItemLinkRecord, BotItemRecord } from './bot-items-schema'

export type BotItemOwnerStatusInput = {
  uids: readonly string[]
  to: BotItemStatus
  reason?: string
  comment?: string
  /** With Waiting, which needs it: what it waits on. */
  note?: string
  /** Per-item `dispatch:` / `automation:` link words verified inactive before a close. */
  inactiveWorkLinks?: Readonly<Record<string, readonly string[]>>
}

/** Fail-closed: any linked dispatch or automation not verified inactive still wakes on close. */
export function hasActiveWorkLink(
  links: readonly BotItemLinkRecord[],
  inactiveWorkLinks?: readonly string[]
): boolean {
  const workLinks = links.filter((link) => link.kind === 'dispatch' || link.kind === 'automation')
  if (workLinks.length === 0) {
    return false
  }
  if (!inactiveWorkLinks || inactiveWorkLinks.length === 0) {
    return true
  }
  const verifiedInactive = new Set(inactiveWorkLinks)
  return workLinks.some((link) => !verifiedInactive.has(linkWords(link)))
}

/** Whether an owner status move owes mail to the item's chat. */
export function ownerStatusShouldWake(
  item: Pick<BotItemRecord, 'status' | 'assigneeKind'>,
  input: { to: BotItemStatus; inactiveWorkLinks?: Readonly<Record<string, readonly string[]>> },
  uid: string,
  hasComment: boolean,
  isWait: boolean,
  links: () => readonly BotItemLinkRecord[]
): boolean {
  if (hasComment) {
    return true
  }
  const closing = input.to === 'done' || input.to === 'canceled'
  if (closing) {
    return hasActiveWorkLink(links(), input.inactiveWorkLinks?.[uid])
  }
  if (item.assigneeKind === 'owner') {
    return false
  }
  return !(isWait && item.status === 'waiting')
}

/** Linked dispatches and automations verified inactive for a close without comment. */
export async function readOwnerCloseInactiveWorkLinks(
  botItems: {
    store: () => {
      viewRows: (uids: readonly string[]) => Promise<{ links: Record<string, BotItemLinkRecord[]> }>
    }
    join: {
      readCloseGuardLinkViews: (
        links: readonly BotItemLinkRecord[],
        options: { pullRequests: boolean; openPrOnly: boolean }
      ) => Promise<BotItemLinkView[]>
    }
  },
  params: { status: BotItemStatus; comment?: string },
  uids: readonly string[]
): Promise<Record<string, string[]> | undefined> {
  if ((params.status !== 'done' && params.status !== 'canceled') || params.comment?.trim()) {
    return undefined
  }
  const workLinks = Object.values((await botItems.store().viewRows(uids)).links)
    .flat()
    .filter((link) => link.kind === 'dispatch' || link.kind === 'automation')
  if (workLinks.length === 0) {
    return undefined
  }
  const views = await botItems.join.readCloseGuardLinkViews(workLinks, {
    pullRequests: false,
    openPrOnly: false
  })
  const inactive: Record<string, string[]> = {}
  for (let index = 0; index < workLinks.length; index++) {
    const link = workLinks[index]!
    const view = views[index]!
    const live =
      (view.kind === 'dispatch' && isLiveBotItemWorker(view.state)) ||
      (view.kind === 'automation' && view.active)
    if (!live) {
      ;(inactive[link.itemUid] ??= []).push(linkWords(link))
    }
  }
  return Object.keys(inactive).length > 0 ? inactive : undefined
}
