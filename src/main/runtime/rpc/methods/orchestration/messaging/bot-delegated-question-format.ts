// Host-authored formatting for routed delegated task questions and single escalated Needs you cards.
import { AGENT_SESSION_ATTACHMENTS_DIR_NAME } from '#shared/agent-session/agent-session-attachments'
import type { Bot } from '#shared/bot-types'
import { botItemAskText, type BotItemAsk } from '#shared/bots/items/bot-item-ask'
import { botItemReference } from '#shared/bots/items/bot-item-references'
import { BOT_ITEM_LIMITS } from '#shared/bots/items/bot-items'
import { stripAnsiEscapeSequences } from '#shared/terminal/protocol/escape/ansi-escape-sequences'
import { toSafeDisplayBlock, toSafeDisplayLine } from '#shared/text/display-text-safety'
import { clipAtWord, sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import type {
  DelegatedQuestionEscalationReason,
  DelegatedQuestionHopNote
} from '../../../../../bots/requests/delegated-question-types'
import type { BotItemRecord } from '../../../../../bots/items/bot-items-schema'
import {
  parseDelegatedQuestionAsk,
  parseDelegatedQuestionHopNotes,
  parseDelegatedQuestionStringList,
  type DelegatedQuestionRow
} from '../../../../orchestration/db/bot-requests/delegated-question-store'

const GOAL_MAX = 600
const REQUEST_EXCERPT_MAX = 240
const HOP_NOTE_MAX = 300

export type DelegatedQuestionEscalationSnapshot = Pick<
  DelegatedQuestionRow,
  | 'origin_item_number'
  | 'goal'
  | 'blocker'
  | 'ask_json'
  | 'visited_bots_json'
  | 'hop_notes_json'
  | 'escalation_reason'
>

function sanitizeLine(value: string, maxLen?: number): string {
  const clean = toSafeDisplayLine(stripAnsiEscapeSequences(value))
  return maxLen !== undefined ? clipAtWord(clean, maxLen) : clean
}

function sanitizeBlock(value: string): string {
  return toSafeDisplayBlock(stripAnsiEscapeSequences(value))
}

const ATTACHMENT_REF_TOKEN = new RegExp(
  `@(?:(?:"[^"]*${AGENT_SESSION_ATTACHMENTS_DIR_NAME}[^"]*")|(?:'[^']*${AGENT_SESSION_ATTACHMENTS_DIR_NAME}[^']*')|(?:[^\\s]*${AGENT_SESSION_ATTACHMENTS_DIR_NAME}[^\\s]*))`,
  'gi'
)

/** Clips a multi-line block to `limit` code units while preserving line breaks (`\n`). */
function clipMultilineBlock(value: string, limit: number): string {
  if (limit <= 0) {
    return ''
  }
  if (value.length <= limit) {
    return value
  }
  const room = sliceAtCodeUnitLimit(value, Math.max(limit - 1, 0))
  const nextChar = value[room.length]
  const atBoundary = nextChar === undefined || /\s/.test(nextChar)
  const lastBreak = atBoundary
    ? room.length
    : Math.max(room.lastIndexOf(' '), room.lastIndexOf('\n'))
  const cut = lastBreak > room.length / 2 ? room.slice(0, lastBreak) : room
  return `${cut.trimEnd().replace(/[\s,;:\u2013\u2014-]+$/u, '')}\u2026`
}

/** Clips `text` to `maxLen` while preserving line breaks and `@path` attachment references intact. */
export function clipPreservingAttachmentRefs(text: string, maxLen: number): string {
  if (maxLen <= 0) {
    return ''
  }
  if (text.length <= maxLen) {
    return text
  }
  const refs: string[] = []
  const seenRefs = new Set<string>()
  for (const match of text.matchAll(ATTACHMENT_REF_TOKEN)) {
    const token = match[0]
    if (token && !seenRefs.has(token)) {
      seenRefs.add(token)
      refs.push(token)
    }
  }
  if (refs.length === 0) {
    return clipMultilineBlock(text, maxLen)
  }
  const refsBlock = refs.join('\n')
  if (refsBlock.length >= maxLen) {
    return clipMultilineBlock(text, maxLen)
  }
  const body = text
    .split('\n')
    .filter((line) => !seenRefs.has(line.trim()))
    .join('\n')
    .trimEnd()
  if (!body) {
    return refsBlock
  }
  const separator = '\n\n'
  const bodyBudget = maxLen - refsBlock.length - separator.length
  if (bodyBudget <= 0) {
    return refsBlock
  }
  const clipped = clipMultilineBlock(body, bodyBudget)
  const missingRefs = refs.filter((ref) => !clipped.includes(ref))
  if (missingRefs.length === 0) {
    return clipped
  }
  const missingBlock = missingRefs.join('\n')
  const finalBudget = maxLen - missingBlock.length - separator.length
  if (finalBudget <= 0) {
    return missingBlock
  }
  return `${clipMultilineBlock(body, finalBudget)}${separator}${missingBlock}`
}

export function buildDelegatedQuestionGoal(
  item: Pick<BotItemRecord, 'title' | 'doneMeans'>,
  rootRequestText?: string | null
): string {
  const parts = [sanitizeLine(item.title)]
  const doneMeans = item.doneMeans ? sanitizeLine(item.doneMeans) : ''
  if (doneMeans) {
    parts.push(`Done means: ${doneMeans}`)
  }
  const excerpt = rootRequestText ? sanitizeLine(rootRequestText, REQUEST_EXCERPT_MAX) : ''
  if (excerpt) {
    parts.push(`Original request: ${excerpt}`)
  }
  return clipMultilineBlock(parts.join('\n'), GOAL_MAX)
}

export function buildDelegatedQuestionBlocker(
  comment: string | undefined,
  ask: BotItemAsk | undefined
): string {
  const raw = ask ? ask.context : comment
  const context = raw ? sanitizeBlock(raw) : ''
  if (context) {
    return context
  }
  if (ask) {
    return sanitizeBlock(botItemAskText(ask))
  }
  return 'Needs a decision to proceed.'
}

export function buildDelegatedQuestionWaitNote(targetBotName: string): string {
  return clipAtWord(
    sanitizeLine(`Waiting on ${targetBotName} to answer delegated question`),
    BOT_ITEM_LIMITS.wait
  )
}

export function buildDelegatedQuestionWaitingComment(
  targetBotName: string,
  blocker: string
): string {
  const safeName = sanitizeLine(targetBotName)
  return clipPreservingAttachmentRefs(
    `Routed delegated question to ${safeName}: ${sanitizeBlock(blocker)}`,
    BOT_ITEM_LIMITS.text
  )
}

export function buildDelegatedQuestionMailBody(input: {
  originBotName: string
  originItemNumber: number
  originItemTitle: string
  goal: string
  blocker: string
  ask?: BotItemAsk
  hopNotes: readonly DelegatedQuestionHopNote[]
}): string {
  const safeOrigin = sanitizeLine(input.originBotName)
  const safeTitle = sanitizeLine(input.originItemTitle)
  const lines = [
    `${safeOrigin} needs a decision on delegated task ${botItemReference(safeTitle, input.originItemNumber)}:`,
    '',
    `Goal: ${sanitizeBlock(input.goal)}`,
    `Blocker: ${sanitizeBlock(input.blocker)}`
  ]
  if (input.ask) {
    lines.push('', 'Questions & options:', botItemAskText({ ...input.ask, context: undefined }))
  }
  if (input.hopNotes.length > 0) {
    lines.push('', 'Delegation chain notes:', ...input.hopNotes.map(formatHopNoteLine))
  }
  return lines.join('\n')
}

function formatHopNoteLine(note: DelegatedQuestionHopNote): string {
  const botName = sanitizeLine(note.botName)
  const cleanedNote = note.note ? sanitizeLine(note.note, HOP_NOTE_MAX) : ''
  const detail = cleanedNote ? ` — ${cleanedNote}` : ''
  switch (note.action) {
    case 'forwarded':
      return `- ${botName} passed the question up${detail}`
    case 'escalated':
      return `- ${botName} escalated to your owner${detail}`
    case 'unavailable':
      return `- ${botName} was unavailable${detail}`
    case 'unanswered':
      return `- ${botName} did not answer${detail}`
  }
}

function escalationReasonSentence(reason: DelegatedQuestionEscalationReason | null): string {
  switch (reason) {
    case 'needs_human':
      return 'Flagged as needing your direct decision (--needs-human).'
    case 'bot_escalated':
      return 'Escalated by the delegating bot for your decision.'
    case 'delegator_unavailable':
      return 'No delegating bot in the chain was available to answer.'
    case 'unanswered':
      return 'The delegating bot ended without answering (silence is not consent).'
    case 'cycle_detected':
      return 'Stopped routing because a cycle was detected in the delegation chain.'
    case 'hop_limit':
      return 'Stopped routing because the maximum delegation hop limit was reached.'
    case 'chain_exhausted':
    case null:
      return 'Reached the top of the delegation chain without an answer.'
  }
}

function botDisplayName(botId: string, bots: readonly Bot[]): string {
  const raw = bots.find((entry) => entry.id === botId)?.name ?? botId
  return sanitizeLine(raw)
}

/** Builds the single enriched Needs you payload, preserving `BotItemAsk` decisions/options verbatim
 *  and guaranteeing rendered text never exceeds `BOT_ITEM_LIMITS.text`. */
export function buildEscalatedNeedsYouContent(
  dq: DelegatedQuestionEscalationSnapshot,
  originItemTitle: string,
  bots: readonly Bot[]
): { comment?: string; ask?: BotItemAsk } {
  const visited = parseDelegatedQuestionStringList(dq.visited_bots_json)
  const hopNotes = parseDelegatedQuestionHopNotes(dq.hop_notes_json)
  const chainNames = visited.map((id) => botDisplayName(id, bots)).join(' → ')
  const safeTitle = sanitizeLine(originItemTitle)
  const sections = [
    `Delegated task: ${botItemReference(safeTitle, dq.origin_item_number)}`,
    `Goal: ${sanitizeBlock(dq.goal)}`,
    `Blocker: ${sanitizeBlock(dq.blocker)}`,
    ...(chainNames ? [`Routing chain: ${chainNames}`] : []),
    `Escalation: ${escalationReasonSentence(dq.escalation_reason)}`,
    ...(hopNotes.length > 0 ? ['Chain notes:', ...hopNotes.map(formatHopNoteLine)] : [])
  ]
  const rawContext = sections.join('\n')
  const ask = parseDelegatedQuestionAsk(dq.ask_json)
  if (!ask) {
    return { comment: clipPreservingAttachmentRefs(rawContext, BOT_ITEM_LIMITS.text) }
  }
  const { context: _originalContext, ...askWithoutContext } = ask
  const decisionsOnlyLength = botItemAskText(askWithoutContext).length
  const available = BOT_ITEM_LIMITS.text - decisionsOnlyLength - 2
  if (available <= 0) {
    return { ask: askWithoutContext }
  }
  let context = clipPreservingAttachmentRefs(rawContext, available)
  let candidate: BotItemAsk = { ...askWithoutContext, ...(context ? { context } : {}) }
  if (botItemAskText(candidate).length > BOT_ITEM_LIMITS.text) {
    const tighter = available - (botItemAskText(candidate).length - BOT_ITEM_LIMITS.text)
    if (tighter <= 0) {
      return { ask: askWithoutContext }
    }
    context = clipPreservingAttachmentRefs(rawContext, tighter)
    candidate = { ...askWithoutContext, ...(context ? { context } : {}) }
  }
  return { ask: candidate }
}
