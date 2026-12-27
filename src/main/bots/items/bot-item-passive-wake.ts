// Passive-wake decision for owner item status writes: suppresses owed mail when Orca would only
// tell the bot to stay silent, while preserving Activity rows and truthful `woke` outcomes.
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { BOT_ITEM_MAIL_SENDER } from '../../../shared/bots/items/bot-item-mail-sender'
import {
  isLiveBotItemWorker,
  type BotItemLinkView,
  type BotItemStatus
} from '../../../shared/bots/items/bot-items'
import type { MessageRow } from '../../runtime/orchestration/db/orchestration-records'
import { linkWords } from './bot-items-input'
import type { BotItemEventRecord, BotItemLinkRecord, BotItemRecord } from './bot-items-schema'
import type { BotItemOwnerStatusTarget } from './bot-items-view-rows'

/** Defer passive ORCA:ITEMS status wakes on Bot Home Chats already idle past this threshold. */
export const IDLE_BOT_HOME_PASSIVE_ITEM_MAIL_MS = 5 * 60_000

const PASSIVE_ITEM_MAIL_KINDS = new Set<string>(['status', 'edited', 'linked'])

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
  return { items, uids: items.map((item) => item.uid), inactiveWorkLinks }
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

/** True when every mailed item change is a passive status/edit/link update with no comment, answer,
 *  reassignment or attached images. */
export function isPassiveBotItemMailChanges(
  changes: readonly { event: Pick<BotItemEventRecord, 'kind'> }[],
  hasImages = false,
  hasAskedInConversation = false
): boolean {
  return (
    !hasImages &&
    !hasAskedInConversation &&
    changes.length > 0 &&
    changes.every(({ event }) => PASSIVE_ITEM_MAIL_KINDS.has(event.kind))
  )
}

/** True when a persisted orchestration message row is a passive `ORCA:ITEMS (status)` notice. */
export function isPassiveBotItemMailRow(
  message: Pick<MessageRow, 'from_handle' | 'type' | 'payload'> | null | undefined
): boolean {
  if (!message || message.from_handle !== BOT_ITEM_MAIL_SENDER || message.type !== 'status') {
    return false
  }
  if (!message.payload) {
    return false
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(message.payload)
  } catch {
    return false
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return false
  }
  if (
    ('askedInConversation' in parsed && typeof parsed.askedInConversation === 'string') ||
    ('images' in parsed && Array.isArray(parsed.images) && parsed.images.length > 0)
  ) {
    return false
  }
  const items: unknown = 'botItems' in parsed ? parsed.botItems : null
  return (
    Array.isArray(items) &&
    items.length > 0 &&
    items.every(
      (entry) =>
        entry !== null &&
        typeof entry === 'object' &&
        'kind' in entry &&
        typeof entry.kind === 'string' &&
        PASSIVE_ITEM_MAIL_KINDS.has(entry.kind)
    )
  )
}

/** True when a Bot Home Chat is not running a turn and has been idle longer than 5 minutes. */
export function isBotHomeChatIdleForPassiveItemMail(
  record: Pick<AgentSessionRecord, 'createdAt' | 'lastTurn'> | null | undefined,
  now: number
): boolean {
  if (!record || record.lastTurn?.state === 'open') {
    return false
  }
  const lastAt = record.lastTurn?.at ?? record.createdAt
  return now - lastAt > IDLE_BOT_HOME_PASSIVE_ITEM_MAIL_MS
}

/** Defers a batch of purely passive `ORCA:ITEMS (status)` rows for an already-idle Bot Home Chat so
 *  they batch onto the next real owner/agent message or turn instead of triggering a cold wake. */
export function narrowIdleHomePassiveItemMail<T extends Pick<MessageRow, 'id' | 'from_handle'>>(
  messages: T[],
  loadMessage: (
    id: string
  ) => Pick<MessageRow, 'from_handle' | 'type' | 'payload'> | null | undefined,
  isIdleHome: boolean
): { messages: T[]; ended: string[]; held?: true } {
  if (
    !isIdleHome ||
    messages.length === 0 ||
    messages.some((message) => message.from_handle !== BOT_ITEM_MAIL_SENDER)
  ) {
    return { messages, ended: [] }
  }
  return messages.every((message) => isPassiveBotItemMailRow(loadMessage(message.id)))
    ? { messages: [], ended: [], held: true }
    : { messages, ended: [] }
}
