// Passive-wake decision for owner item status writes: suppresses owed mail when Orca would only
// tell the bot to stay silent, while preserving Activity rows and truthful `woke` outcomes.
import {
  isLiveBotItemWorker,
  type BotItemLinkView,
  type BotItemStatus
} from '../../shared/bots/bot-items'
import { linkWords } from './bot-items-input'
import type { BotItemLinkRecord, BotItemRecord } from './bot-items-schema'
import type { BotItemOwnerStatusTarget } from './bot-items-view-rows'

export type BotItemOwnerStatusInput = {
  uids: readonly string[]
  expectedBotIds?: Readonly<Record<string, string>>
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

/** Whether an owner status move is a commentless close that must check linked work before staying quiet. */
export function needsOwnerCloseWorkLinkCheck(params: {
  status: BotItemStatus
  comment?: string
}): boolean {
  return (params.status === 'done' || params.status === 'canceled') && !params.comment?.trim()
}

/** Resolves owner-status targets and (for commentless closes) checks any linked work in one store read. */
export async function readOwnerStatusCloseInputs(
  botItems: {
    store: () => {
      ownerStatusTargets: (
        refs: readonly string[],
        includeWorkLinks: boolean
      ) => Promise<{ items: BotItemOwnerStatusTarget[]; workLinks: BotItemLinkRecord[] }>
    }
    join: {
      readCloseGuardLinkViews: (
        links: readonly BotItemLinkRecord[],
        options: { pullRequests: boolean; openPrOnly: boolean }
      ) => Promise<BotItemLinkView[]>
    }
  },
  params: { botId?: string; items: readonly string[]; status: BotItemStatus; comment?: string },
  assertOwnership: (botId: string | undefined, items: readonly BotItemOwnerStatusTarget[]) => void
): Promise<{
  items: BotItemOwnerStatusTarget[]
  uids: string[]
  expectedBotIds: Record<string, string>
  inactiveWorkLinks: Record<string, string[]> | undefined
}> {
  const checkWorkLinks = needsOwnerCloseWorkLinkCheck(params)
  const { items, workLinks } = await botItems
    .store()
    .ownerStatusTargets(params.items, checkWorkLinks)
  assertOwnership(params.botId, items)
  const inactiveWorkLinks = checkWorkLinks
    ? await readOwnerCloseInactiveWorkLinks(botItems.join, workLinks)
    : undefined
  return {
    items,
    uids: items.map((item) => item.uid),
    expectedBotIds: Object.fromEntries(items.map(({ uid, ownerBotId }) => [uid, ownerBotId])),
    inactiveWorkLinks
  }
}

/** Linked dispatches and automations verified inactive for a close without comment. */
export async function readOwnerCloseInactiveWorkLinks(
  join: {
    readCloseGuardLinkViews: (
      links: readonly BotItemLinkRecord[],
      options: { pullRequests: boolean; openPrOnly: boolean }
    ) => Promise<BotItemLinkView[]>
  },
  workLinks: readonly BotItemLinkRecord[]
): Promise<Record<string, string[]> | undefined> {
  if (workLinks.length === 0) {
    return undefined
  }
  let views: BotItemLinkView[]
  try {
    views = await join.readCloseGuardLinkViews(workLinks, {
      pullRequests: false,
      openPrOnly: false
    })
  } catch (error) {
    // Fail closed: if live work state cannot be read, treat linked work as active so close still wakes.
    console.warn('[bots] items: could not check linked work before owner close', error)
    return undefined
  }
  const inactive: Record<string, string[]> = {}
  for (let index = 0; index < workLinks.length; index++) {
    const link = workLinks[index]!
    const view = views[index]
    if (!view) {
      continue
    }
    const live =
      (view.kind === 'dispatch' && isLiveBotItemWorker(view.state)) ||
      (view.kind === 'automation' && view.active)
    if (!live) {
      ;(inactive[link.itemUid] ??= []).push(linkWords(link))
    }
  }
  return Object.keys(inactive).length > 0 ? inactive : undefined
}
