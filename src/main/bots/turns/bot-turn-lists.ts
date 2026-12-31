import { createHash } from 'node:crypto'

export type BotTurnList = {
  text: string
  /** Empty when the text says there is nothing to list. */
  key: string
}

/** Undefined means unread or out of scope. Null means read and empty. */
export type BotTurnLists = {
  chats?: BotTurnList | null
  work?: BotTurnList
  scope?: readonly string[]
}

// Only live sends can be revoked. The stored key contains no message IDs.
export type BotListReceipt = { chats: string; work: string; chatsFrom?: string; workFrom?: string }

const NO_CHATS: BotTurnList = {
  text: '[Orca: no other reachable chats active in the last 48 h have anything to report.]',
  key: ''
}
const EMPTY = '-'
const UNKNOWN = '?'
const digest = (key: string) => createHash('sha256').update(key).digest('base64url')

// Both hashes fit the 128-character recentChats field.
export function botListKey({ chats, work }: BotListReceipt): string {
  return `v1.${chats}.${work}`
}

export function unknownBotLists(): BotListReceipt {
  return { chats: UNKNOWN, work: UNKNOWN }
}

export function freshBotLists(): BotListReceipt {
  return { chats: EMPTY, work: EMPTY }
}

function listUpdate(before: string, list: BotTurnList | undefined, scope?: readonly string[]) {
  if (!list) {
    return null
  }
  const key = list.key ? digest(scope ? JSON.stringify([scope, list.key]) : list.key) : EMPTY
  return before === key ? null : { text: list.text, key }
}

function invalidate(before: BotListReceipt, chats: boolean, work: boolean): BotListReceipt {
  return {
    chats: chats ? UNKNOWN : before.chats,
    chatsFrom: chats ? undefined : before.chatsFrom,
    work: work ? UNKNOWN : before.work,
    workFrom: work ? undefined : before.workFrom
  }
}

export function unrunBotLists(before: BotListReceipt | undefined, id: string) {
  if (before && (before.chatsFrom === id || before.workFrom === id)) {
    return invalidate(before, before.chatsFrom === id, before.workFrom === id)
  }
  return undefined
}

export function botTurnListsUpdate(before: BotListReceipt, lists: BotTurnLists, id?: string) {
  const chats = listUpdate(before.chats, lists.chats === null ? NO_CHATS : lists.chats)
  const work = listUpdate(before.work, lists.work, lists.scope)
  if (!chats && !work) {
    return null
  }
  return {
    text: [chats?.text, work?.text].filter(Boolean).join('\n\n'),
    next: {
      chats: chats?.key ?? before.chats,
      chatsFrom: chats ? id : before.chatsFrom,
      work: work?.key ?? before.work,
      workFrom: work ? id : before.workFrom
    },
    // A lost acknowledgement invalidates only what this send may have replaced.
    uncertain: invalidate(before, !!chats, !!work)
  }
}
