import type { BotGroupMessage } from '../../shared/bots/bot-group'
import { blankBotGroupReplyReferences } from '../../shared/bots/bot-group-mentions'
import { blankBotGroupMarkdown } from './bot-group-mention-handoffs'
import type { BotGroupRuntime } from './bot-group-runtime'
import { isGroupTurnStopped } from './bot-group-stopped-turn'

type ReportMember = { id: string; name: string }

export async function addressedBotGroupReportRecipients(
  authorId: string,
  fullText: string,
  roster: readonly ReportMember[]
): Promise<string[]> {
  const text = blankBotGroupReportQuotes(
    blankBotGroupReplyReferences(await blankBotGroupMarkdown(fullText))
  )
  const starts = [0, ...Array.from(text.matchAll(/[.!?;。！？；—–\n]/g), ({ index }) => index + 1)]
  const prefix = /[ \t]*(?:(?:[-+*]|\d+[.)])[ \t]+)?/y
  const clauses = starts.map((start) => {
    prefix.lastIndex = start
    prefix.test(text)
    return prefix.lastIndex
  })
  return roster
    .filter(
      ({ id, name }) => id !== authorId && name.length > 0 && explicitlyAsked(text, clauses, name)
    )
    .map(({ id }) => id)
}

const QUOTE_CLOSERS = new Map([
  ['"', '"'],
  ["'", "'"],
  ['“', '”'],
  ['‘', '’'],
  ['「', '」'],
  ['『', '』']
])
const QUOTE_ENDS = new Set(QUOTE_CLOSERS.values())
const WORD_CHARACTER = /[\p{L}\p{M}\p{N}_]/u

function isApostrophe(characters: readonly string[], index: number): boolean {
  const previous = characters[index - 1] ?? ''
  const next = characters[index + 1] ?? ''
  if (!WORD_CHARACTER.test(previous)) {
    return false
  }
  if (WORD_CHARACTER.test(next)) {
    return true
  }
  if (!/[sS]/.test(previous) || !/[ \t]/.test(next)) {
    return false
  }
  let nextWord = index + 2
  while (/[ \t]/.test(characters[nextWord] ?? '')) {
    nextWord++
  }
  return WORD_CHARACTER.test(characters[nextWord] ?? '')
}

export function blankBotGroupReportQuotes(
  text: string,
  replaceQuote?: (contents: string) => string
): string {
  const characters = [...text]
  const parts: string[] = []
  let offset = 0
  for (let start = 0; start < characters.length; start++) {
    const opener = characters[start]
    if ((opener === "'" || opener === '’') && isApostrophe(characters, start)) {
      continue
    }
    const trailingSingleQuote = opener === "'" && WORD_CHARACTER.test(characters[start - 1] ?? '')
    const closer = trailingSingleQuote ? undefined : QUOTE_CLOSERS.get(opener)
    if (!closer) {
      // Without an opening delimiter the excerpt could include earlier text.
      if (QUOTE_ENDS.has(opener)) {
        return ''
      }
      continue
    }
    const closing = reportQuoteEnd(characters, start, opener, closer)
    if (replaceQuote && closing === undefined) {
      return ''
    }
    const end = closing ?? characters.length
    parts.push(
      characters.slice(offset, start).join(''),
      replaceQuote
        ? replaceQuote(characters.slice(start + 1, end - 1).join(''))
        : ' '.repeat(end - start)
    )
    offset = end
    start = end - 1
  }
  parts.push(characters.slice(offset).join(''))
  return parts.join('')
}

function reportQuoteEnd(
  characters: readonly string[],
  start: number,
  opener: string,
  closer: string
): number | undefined {
  let depth = 1
  for (let index = start + 1; index < characters.length; index++) {
    const character = characters[index]
    if (character === '\\' && opener === closer) {
      index++
    } else if (character === opener && opener !== closer) {
      depth++
    } else if (character === closer) {
      const followedByWord = WORD_CHARACTER.test(characters[index + 1] ?? '')
      // A quote opening a word can start a nested excerpt, even with the same delimiter.
      if (opener === closer && followedByWord && !WORD_CHARACTER.test(characters[index - 1])) {
        depth++
        continue
      }
      if ((closer === "'" || closer === '’') && followedByWord) {
        continue
      }
      if (--depth === 0) {
        return index + 1
      }
    }
  }
  return undefined
}

function explicitlyAsked(text: string, clauses: readonly number[], name: string): boolean {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const address = `@?${escaped}(?![\\p{L}\\p{N}_])`
  const request = '(?:please\\b|(?:can|could|would|will) you\\b|请)'
  const imperative =
    '(?:check|confirm|fix|inspect|investigate|reproduce|rerun|review|test|verify)\\b'
  const lineBreak = '\\r?\\n[ \\t]*'
  const gap = `[ \\t]*(?:${lineBreak})?`
  const wordGap = `(?:[ \\t]+|[ \\t]*${lineBreak})`
  const addressedRequest = `(?:${request}|[,，:：](?:${gap}(?:${request}|${imperative})|[^.!?;。！？；—–\\n]*[?？]))`
  const ask = new RegExp(
    `(?:${address}${gap}${addressedRequest}|` +
      `(?:please|can|could|would|will)${wordGap}${address}(?:[ \\t]|[,，:：]))`,
    'iuy'
  )
  return clauses.some((start) => {
    ask.lastIndex = start
    return ask.test(text)
  })
}

export function uninvitedBotGroupReportRecipients(
  groups: BotGroupRuntime,
  report: BotGroupMessage,
  recipients: string[]
): string[] {
  if (!report.reportOperationId || report.author.kind !== 'bot') {
    return recipients
  }
  const source = groups.store.operationMessage(report.reportOperationId)
  const turn = source?.turns.find(({ operationId }) => operationId === report.reportOperationId)
  if (
    !source ||
    !turn ||
    source.groupId !== report.groupId ||
    source.threadId !== report.threadId ||
    isGroupTurnStopped(groups, source, turn)
  ) {
    return []
  }
  const invited = new Set([turn.botId, ...(turn.handedOff ?? []), ...(turn.mailed ?? [])])
  return recipients.filter((id) => !invited.has(id))
}
