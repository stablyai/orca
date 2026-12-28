import { createHash } from 'node:crypto'
import { NOTHING_LIVE } from '../chats/bot-active-work'

export type BotTurnList = {
  text: string
  key: string
}

/** Undefined means unread or out of scope. Null means read and empty. */
export type BotTurnLists = {
  chats?: BotTurnList | null
  work?: BotTurnList | null
  projectWorktrees?: BotTurnList | null
  scope?: readonly string[]
}

// Only live sends can be revoked. The stored key contains no message IDs.
export type BotListReceipt = {
  chats: string
  work: string
  projectWorktrees?: string
  chatsFrom?: string
  workFrom?: string
  projectWorktreesFrom?: string
}

const EMPTY = '-'
const UNKNOWN = '?'
const digest = (key: string) => createHash('sha256').update(key).digest('base64url')
// 32 base64url chars = 192 bits; `v1.<43>.<43>.<32>` = 123 chars <= 128-char `recentChats` cap.
const shortDigest = (key: string) => digest(key).slice(0, 32)

// All hashes fit the 128-character recentChats field.
export function botListKey({ chats, work, projectWorktrees }: BotListReceipt): string {
  return projectWorktrees && projectWorktrees !== EMPTY && projectWorktrees !== UNKNOWN
    ? `v1.${chats}.${work}.${projectWorktrees}`
    : `v1.${chats}.${work}`
}

export function unknownBotLists(): BotListReceipt {
  return { chats: UNKNOWN, work: UNKNOWN, projectWorktrees: UNKNOWN }
}

export function freshBotLists(): BotListReceipt {
  return { chats: EMPTY, work: EMPTY, projectWorktrees: EMPTY }
}

function listUpdate(
  before: string,
  list: BotTurnList | null | undefined,
  clear: string | null,
  scope?: readonly string[],
  hash: (key: string) => string = digest
) {
  if (list === undefined) {
    return null
  }
  if (list === null) {
    if (clear === null || before === EMPTY) {
      return null
    }
    return { text: clear, key: EMPTY }
  }
  const key = hash(scope ? JSON.stringify([scope, list.key]) : list.key)
  return before === key ? null : { text: list.text, key }
}

function invalidate(
  before: BotListReceipt,
  chats: boolean,
  work: boolean,
  projectWorktrees: boolean
): BotListReceipt {
  return {
    chats: chats ? UNKNOWN : before.chats,
    chatsFrom: chats ? undefined : before.chatsFrom,
    work: work ? UNKNOWN : before.work,
    workFrom: work ? undefined : before.workFrom,
    projectWorktrees: projectWorktrees ? UNKNOWN : (before.projectWorktrees ?? EMPTY),
    projectWorktreesFrom: projectWorktrees ? undefined : before.projectWorktreesFrom
  }
}

export function unrunBotLists(before: BotListReceipt | undefined, id: string) {
  if (
    before &&
    (before.chatsFrom === id || before.workFrom === id || before.projectWorktreesFrom === id)
  ) {
    return invalidate(
      before,
      before.chatsFrom === id,
      before.workFrom === id,
      before.projectWorktreesFrom === id
    )
  }
  return undefined
}

export function botTurnListsUpdate(before: BotListReceipt, lists: BotTurnLists, id?: string) {
  const chats = listUpdate(
    before.chats,
    lists.chats,
    '[Orca: no other reachable chats active in the last 48 h have anything to report.]'
  )
  const work = listUpdate(before.work, lists.work, NOTHING_LIVE, lists.scope)
  const projectWorktrees = listUpdate(
    before.projectWorktrees ?? EMPTY,
    lists.projectWorktrees,
    null,
    undefined,
    shortDigest
  )
  if (!chats && !work && !projectWorktrees) {
    return null
  }
  return {
    text: [chats?.text, work?.text, projectWorktrees?.text].filter(Boolean).join('\n\n'),
    next: {
      chats: chats?.key ?? before.chats,
      chatsFrom: chats ? id : before.chatsFrom,
      work: work?.key ?? before.work,
      workFrom: work ? id : before.workFrom,
      projectWorktrees: projectWorktrees?.key ?? before.projectWorktrees ?? EMPTY,
      projectWorktreesFrom: projectWorktrees ? id : before.projectWorktreesFrom
    },
    // A lost acknowledgement invalidates only what this send may have replaced.
    uncertain: invalidate(before, !!chats, !!work, !!projectWorktrees)
  }
}
