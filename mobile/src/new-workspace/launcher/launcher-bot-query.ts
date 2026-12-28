import { foldSearchText } from '../../../../src/shared/locale-lowercase-index'

// An `@` that starts a word, as a mention does; an email address has something before it.
const BOT_QUERY = /(^|\s)@([^\s@]*)$/

/** What is being typed after an `@` at the end of the task; null while none is. */
export function launcherBotQuery(text: string): string | null {
  return BOT_QUERY.exec(text)?.[2] ?? null
}

/** The task once the bot it named is who it goes to. */
export function withoutBotQuery(text: string): string {
  return text.replace(BOT_QUERY, '$1')
}

export function botsNamed<T extends { name: string }>(
  bots: readonly T[],
  query: string | null
): readonly T[] {
  const folded = foldSearchText(query ?? '')
  return folded
    ? bots.filter(({ name }) =>
        foldSearchText(name)
          .split(/[\s-]+/)
          .some((word) => word.startsWith(folded))
      )
    : bots
}
