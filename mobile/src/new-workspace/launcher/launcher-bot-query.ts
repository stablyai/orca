import {
  matchBotSearchText,
  startsUnspacedBotSearchWord
} from '../../../../src/shared/bots/sidebar/bot-sidebar-search'

const BOT_QUERY = /(^|.)@([^\s@]*)$/su

// An `@` that starts a word, as a mention does; an email address has something before it. Chinese and
// Japanese put no space there.
function botQueryMatch(text: string): RegExpExecArray | null {
  const match = BOT_QUERY.exec(text)
  return match && (!match[1]?.trim() || startsUnspacedBotSearchWord(match[1])) ? match : null
}

/** What is being typed after an `@` at the end of the task; null while none is. */
export function launcherBotQuery(text: string): string | null {
  return botQueryMatch(text)?.[2] ?? null
}

/** The task once the bot it named is who it goes to. */
export function withoutBotQuery(text: string): string {
  const match = botQueryMatch(text)
  return match ? text.slice(0, match.index + (match[1]?.length ?? 0)) : text
}

export function botsNamed<T extends { name: string }>(
  bots: readonly T[],
  query: string
): readonly T[] {
  return query ? bots.filter(({ name }) => matchBotSearchText(name, query)) : bots
}
