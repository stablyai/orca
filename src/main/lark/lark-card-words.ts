// Orca's own words on a card in every language: Lark shows a reader theirs.
import type { PendingPromptOption } from '../../shared/agent-status/contracts/agent-pending-prompt'
import type { ConnectorOwnActivity } from '../../shared/connectors/connector-turn-activity-contract'
import { englishTranslate } from '../../shared/i18n/english-translate'
import { formatNativeChatDuration } from '../../shared/native-chat/transcript/turns/native-chat-duration'
import table from './lark-card-word-table.json'

type LarkCardWords = (typeof table)['en_us']

// Every language Orca and Feishu/Lark share; Lark has no Turkish.
const LARK_CARD_WORDS: Record<string, LarkCardWords> = { ...table, zh_tw: table.zh_hk }

/** `content` is for a client that reads no `i18n_content`. */
export type LarkCardText = { content: string; i18n_content?: Record<string, string> }

/** The same line in every language. */
export function larkCardText(write: (words: LarkCardWords) => string): LarkCardText {
  const lines = Object.entries(LARK_CARD_WORDS).map(([language, words]) => [language, write(words)])
  return { content: write(table.en_us), i18n_content: Object.fromEntries(lines) }
}

/** `text` with `change` made in each language; a plain string is somebody's own words. */
export function mapLarkCardText(
  text: string | LarkCardText,
  change: (line: string) => string = (line) => line
): LarkCardText {
  const { content, i18n_content } = typeof text === 'string' ? { content: text } : text
  const lines = Object.entries(i18n_content ?? {}).map(([language, line]) => [
    language,
    change(line)
  ])
  return {
    content: change(content),
    ...(i18n_content ? { i18n_content: Object.fromEntries(lines) } : {})
  }
}

export const fillLarkWords = (line: string, values: Record<string, string>): string =>
  englishTranslate('', line, values)

export function larkOptionText({ own, label }: PendingPromptOption): string | LarkCardText {
  return own ? larkCardText((words) => words[own]) : label
}

export const larkActivityText = ({ line, detail = '' }: ConnectorOwnActivity): LarkCardText =>
  larkCardText((words) => fillLarkWords(words[line], { detail }))

export function larkTurnTime(words: LarkCardWords, tookMs: number): string {
  // By the last part of the time's catalog key.
  const forms: Partial<Record<string, string>> = words
  return formatNativeChatDuration(
    Math.max(1, Math.round(tookMs / 1_000)),
    (key, fallback, values) =>
      englishTranslate(key, forms[key.split('.').at(-1) ?? ''] ?? fallback, values)
  )
}
