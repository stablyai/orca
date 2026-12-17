import { createHash } from 'node:crypto'
import { NOTHING_LIVE } from './bot-active-work'

export type BotTurnList = {
  text: string
  key: string
}

/** Undefined means unread or out of scope. Null means read and empty. */
export type BotTurnLists = {
  chats?: BotTurnList | null
  work?: BotTurnList | null
  scope?: readonly string[]
}

export type BotListReceipt = { chats: string; work: string }

const EMPTY = '-'
const UNKNOWN = '?'
const digest = (key: string) => createHash('sha256').update(key).digest('base64url')

// Both hashes fit the 128-character recentChats field. A legacy combined hash proves neither list.
export function botListKey({ chats, work }: BotListReceipt): string {
  return `v1.${chats}.${work}`
}

export function restoredBotLists(key?: string): BotListReceipt {
  const [version, chats, work] = key?.split('.') ?? []
  const slot = (value?: string) =>
    version === 'v1' && value && (value === EMPTY || /^[\w-]{43}$/.test(value)) ? value : UNKNOWN
  return { chats: slot(chats), work: slot(work) }
}

export function freshBotLists(): BotListReceipt {
  return { chats: EMPTY, work: EMPTY }
}

export function forgottenBotLists({ chats, work }: BotListReceipt): BotListReceipt {
  return { chats: chats === EMPTY ? EMPTY : UNKNOWN, work: work === EMPTY ? EMPTY : UNKNOWN }
}

function listUpdate(
  before: string,
  list: BotTurnList | null | undefined,
  clear: string,
  scope?: readonly string[]
) {
  if (list === undefined) {
    return null
  }
  const key = list ? digest(scope ? JSON.stringify([scope, list.key]) : list.key) : EMPTY
  return before === key ? null : { text: list?.text ?? clear, key }
}

export function botTurnListsUpdate(before: BotListReceipt, lists: BotTurnLists) {
  const chats = listUpdate(
    before.chats,
    lists.chats,
    '[Orca: you have no other chats active in the last 48 h.]'
  )
  const work = listUpdate(before.work, lists.work, NOTHING_LIVE, lists.scope)
  if (!chats && !work) {
    return null
  }
  return {
    text: [chats?.text, work?.text].filter(Boolean).join('\n\n'),
    next: { chats: chats?.key ?? before.chats, work: work?.key ?? before.work },
    // A lost acknowledgement invalidates only what this send may have replaced.
    uncertain: { chats: chats ? UNKNOWN : before.chats, work: work ? UNKNOWN : before.work }
  }
}
