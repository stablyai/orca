// A bot turn's item notes draw as one Items card where its first note sat, each item once as it ended:
// In progress then Done reads Done. The later notes draw nothing.
import { isAgentSessionReplyBoundary } from '#shared/agent-session/journal/agent-session-reply-boundary'
import { isQuietBotResult } from '#shared/bot-quiet-result'
import type { BotItemNoteView } from '#shared/bots/items/bot-item-note'
import {
  botItemMailEvents,
  foldBotItemNotes,
  isBotItemMail
} from '#shared/bots/items/bot-item-note-runs'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { nativeChatBotNoteAskedItems } from '#shared/native-chat/transcript/bot-chat/native-chat-bot-chat-rows'
import { isImageOperation } from '#shared/native-chat/transcript/images/native-chat-generated-image'
import { deriveNativeChatRowContent } from '#shared/native-chat/transcript/row-content/native-chat-row-content'
import { nativeChatRowRendersProse } from '#shared/native-chat/transcript/folding/native-chat-trailing-run'
import { drawsOnlyQuietMarker } from '#shared/native-chat/transcript/turns/native-chat-quiet-turns'

const hiddenRows = new WeakMap<NativeChatMessage, NativeChatMessage>()
const mergedRows = new WeakMap<
  NativeChatMessage,
  { members: readonly NativeChatMessage[]; row: NativeChatMessage }
>()

function hidden(message: NativeChatMessage): NativeChatMessage {
  let row = hiddenRows.get(message)
  if (!row) {
    row = { ...message, blocks: [], botItemNote: undefined }
    hiddenRows.set(message, row)
  }
  return row
}

/** The first note carrying every member's entries, the same object while its members are. */
function merged(rows: readonly NativeChatMessage[], indices: readonly number[]): NativeChatMessage {
  const first = rows[indices[0]!]!
  const last = mergedRows.get(first)
  if (
    last &&
    last.members.length === indices.length &&
    last.members.every((member, index) => member === rows[indices[index]!])
  ) {
    return last.row
  }
  const members = indices.map((index) => rows[index]!)
  const note = first.botItemNote!
  const row = {
    ...first,
    botItemNote: {
      ...note,
      entries: members.flatMap((member) => member.botItemNote?.entries ?? [])
    }
  }
  mergedRows.set(first, { members, row })
  return row
}

function isPersonMessage(row: NativeChatMessage): boolean {
  return row.role === 'user' && !row.from && !row.automationRun
}

function isNoteSegmentBreak(row: NativeChatMessage): boolean {
  return isPersonMessage(row) || isBotItemMail(row) || isAgentSessionReplyBoundary(row)
}

function waitingAsks(note: BotItemNoteView): { uid: string; questionId?: string }[] {
  return nativeChatBotNoteAskedItems(note).filter(
    ({ uid }) => note.entries.findLast((entry) => entry.uid === uid)?.status === 'needs_you'
  )
}

function matchableAsks(note: BotItemNoteView): BotTurnAskedQuestion[] {
  const asked = new Map<string, string>()
  for (const { uid, questionId } of nativeChatBotNoteAskedItems(note)) {
    if (questionId === undefined) {
      continue
    }
    const status = note.entries.findLast((entry) => entry.uid === uid)?.status
    if (status !== 'done' && status !== 'canceled') {
      asked.set(uid, questionId)
    }
  }
  return [...asked].map(([uid, questionId]) => ({ uid, questionId }))
}

function noteHasWaitingAsk(note: BotItemNoteView): boolean {
  return waitingAsks(note).length > 0
}

function noteFinalStatuses(note: BotItemNoteView): Map<string, string> {
  const statusUids = new Set<string>()
  const latestStatus = new Map<string, string>()
  for (const entry of note.entries) {
    if (entry.event === 'status') {
      statusUids.add(entry.uid)
    }
    latestStatus.set(entry.uid, entry.status)
  }
  const final = new Map<string, string>()
  for (const uid of statusUids) {
    const status = latestStatus.get(uid)
    if (status !== undefined) {
      final.set(uid, status)
    }
  }
  return final
}

function hasVisibleAssistantProse(row: NativeChatMessage): boolean {
  if (
    row.role !== 'assistant' ||
    drawsOnlyQuietMarker(row) ||
    !nativeChatRowRendersProse(row) ||
    row.blocks.some(isImageOperation)
  ) {
    return false
  }
  return !isQuietBotResult(deriveNativeChatRowContent(row.blocks).markdown)
}

// Unmatched worker links keep their own line even when this turn also changes the same item.
export function groupsWithBotTurn(note: BotItemNoteView): boolean {
  return note.by === 'bot' && !note.run && note.entries.some((entry) => entry.event !== 'linked')
}

/** The shared fold, then each turn's notes as one; same length and order as `messages`. */
export function foldBotTurnNotes<T extends readonly NativeChatMessage[]>(
  messages: T,
  turnKeys: readonly (string | undefined)[],
  workingTurnKey?: string
): T | NativeChatMessage[] {
  const rows = foldBotItemNotes(messages, turnKeys, workingTurnKey)
  // foldBotItemNotes returns messages unchanged only when no row carries a botItemNote or item mail.
  if (rows === messages || rows.length < 2) {
    return rows
  }
  const groups = new Map<string, number[]>()
  let hasMerge = false
  let segment = 0
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]!
    // Item mail and reply boundaries split note folding so closes cannot move across wake proofs.
    if (isNoteSegmentBreak(row)) {
      segment += 1
    }
    const note = row.botItemNote
    if (!note || !groupsWithBotTurn(note)) {
      continue
    }
    // Notes for different owning bots keep their own cards.
    const key = `${segment}|${turnKeys[index] ?? ''}|${note.owner?.botId ?? ''}`
    const indices = groups.get(key)
    if (indices) {
      indices.push(index)
      hasMerge = true
    } else {
      groups.set(key, [index])
    }
  }
  if (!hasMerge) {
    return rows
  }
  const out = rows.slice()
  for (const indices of groups.values()) {
    if (indices.length < 2) {
      continue
    }
    out[indices[0]!] = merged(rows, indices)
    for (let i = 1; i < indices.length; i += 1) {
      const index = indices[i]!
      out[index] = hidden(rows[index]!)
    }
  }
  return out
}

/** Moves a bot's open ask card after the last visible assistant prose in the same turn segment
 *  so the user reads the bot's explanation before the card and any in-place answer. */
export function orderBotTurnAsks(
  rows: readonly NativeChatMessage[],
  turnKeys: readonly (string | undefined)[]
): { rows: readonly NativeChatMessage[]; turnKeys: readonly (string | undefined)[] } {
  if (rows.length < 2) {
    return { rows, turnKeys }
  }
  const movedAfter = new Map<number, number[]>()
  const moved = new Set<number>()
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]!
    const note = row.botItemNote
    const turnKey = turnKeys[index]
    if (!note || note.by !== 'bot' || turnKey === undefined || !noteHasWaitingAsk(note)) {
      continue
    }
    let target = -1
    for (let j = index + 1; j < rows.length; j += 1) {
      const next = rows[j]!
      if (
        turnKeys[j] !== turnKey ||
        isNoteSegmentBreak(next) ||
        (next.role === 'user' && next.automationRun !== undefined)
      ) {
        break
      }
      if (hasVisibleAssistantProse(next)) {
        target = j
      }
    }
    if (target === -1) {
      continue
    }
    moved.add(index)
    const bucket = movedAfter.get(target)
    if (bucket) {
      bucket.push(index)
    } else {
      movedAfter.set(target, [index])
    }
  }
  if (moved.size === 0) {
    return { rows, turnKeys }
  }
  const nextRows: NativeChatMessage[] = []
  const nextTurnKeys: (string | undefined)[] = []
  for (let index = 0; index < rows.length; index += 1) {
    if (!moved.has(index)) {
      nextRows.push(rows[index]!)
      nextTurnKeys.push(turnKeys[index])
    }
    const bucket = movedAfter.get(index)
    if (bucket) {
      for (const movedIndex of bucket) {
        nextRows.push(rows[movedIndex]!)
        nextTurnKeys.push(turnKeys[movedIndex])
      }
    }
  }
  return { rows: nextRows, turnKeys: nextTurnKeys }
}

type BotTurnAskedQuestion = { uid: string; questionId: string }

export const botTurnQuestionKey = (uid: string, questionId: string): string =>
  `${uid}\0${questionId}`

/** Unique bot-asked item questions with concrete event ids, used to look up loaded answer events. */
export function botTurnAskedQuestions(rows: readonly NativeChatMessage[]): BotTurnAskedQuestion[] {
  const seen = new Set<string>()
  const asks: BotTurnAskedQuestion[] = []
  for (const row of rows) {
    const note = row.botItemNote
    if (!note || note.by !== 'bot') {
      continue
    }
    for (const { uid, questionId } of matchableAsks(note)) {
      const key = botTurnQuestionKey(uid, questionId)
      if (!seen.has(key)) {
        seen.add(key)
        asks.push({ uid, questionId })
      }
    }
  }
  return asks
}

const NO_COMPLETIONS: ReadonlyMap<string, ReadonlySet<string>> = new Map()

/** Maps each settled quiet-turn note row id to the item uids whose asked question is proven
 *  answered by item mail in that same turn (before any wakeup boundary) via matching loaded
 *  answer event ids, and explicitly transitioned to done. Never infers unloaded items or
 *  unlisted batch events, and never fires for canceled, unscoped/non-quiet turns, unrelated
 *  wake turns, unrelated items, or duplicate closes of the same ask. */
export function quietItemMailCompletions(
  rows: readonly NativeChatMessage[],
  turnKeys: readonly (string | undefined)[],
  quietTurns: ReadonlySet<string> | undefined,
  answerEventIdsByQuestion?: ReadonlyMap<string, ReadonlySet<string>>
): ReadonlyMap<string, ReadonlySet<string>> {
  if (rows.length === 0 || !answerEventIdsByQuestion || answerEventIdsByQuestion.size === 0) {
    return NO_COMPLETIONS
  }
  const askedQuestionByUid = new Map<string, string>()
  const wokenByTurn = new Map<string, Set<string>>()
  let completions: Map<string, Set<string>> | null = null
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]!
    const turnKey = turnKeys[index]
    if (isAgentSessionReplyBoundary(row)) {
      if (turnKey !== undefined) {
        wokenByTurn.delete(turnKey)
      }
      continue
    }
    if (isBotItemMail(row)) {
      if (turnKey === undefined || askedQuestionByUid.size === 0) {
        continue
      }
      const mailEvents = botItemMailEvents({
        kind: 'message',
        role: 'user',
        blocks: [],
        from: row.from
      })
      if (mailEvents.length === 0) {
        continue
      }
      for (const [uid, questionId] of askedQuestionByUid) {
        const answers = answerEventIdsByQuestion.get(botTurnQuestionKey(uid, questionId))
        if (!answers || !mailEvents.some((eventId) => answers.has(eventId))) {
          continue
        }
        let turnWoken = wokenByTurn.get(turnKey)
        if (!turnWoken) {
          turnWoken = new Set()
          wokenByTurn.set(turnKey, turnWoken)
        }
        turnWoken.add(uid)
      }
      continue
    }
    const note = row.botItemNote
    if (!note || note.by !== 'bot') {
      continue
    }
    const isQuietTurn = turnKey !== undefined && quietTurns?.has(turnKey) === true
    const turnWoken = turnKey !== undefined ? wokenByTurn.get(turnKey) : undefined
    for (const [uid, status] of noteFinalStatuses(note)) {
      if (status !== 'done' && status !== 'canceled') {
        continue
      }
      const wasWoken = turnWoken?.has(uid) === true
      askedQuestionByUid.delete(uid)
      for (const uids of wokenByTurn.values()) {
        uids.delete(uid)
      }
      if (status === 'done' && wasWoken && isQuietTurn) {
        completions ??= new Map()
        let uids = completions.get(row.id)
        if (!uids) {
          uids = new Set()
          completions.set(row.id, uids)
        }
        uids.add(uid)
      }
    }
    for (const { uid, questionId } of matchableAsks(note)) {
      askedQuestionByUid.set(uid, questionId)
    }
  }
  return completions ?? NO_COMPLETIONS
}
