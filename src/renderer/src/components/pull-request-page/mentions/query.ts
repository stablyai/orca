import type { MentionOption, MentionQuery } from '../page-types'

export function findMentionQuery(value: string, caret: number): MentionQuery | null {
  const beforeCaret = value.slice(0, caret)
  const match = /(^|[\s\p{Ps},、，،])@([\p{L}\p{M}\p{N}_-]*)$/u.exec(beforeCaret)
  if (!match) {
    return null
  }
  const query = match[2] ?? ''
  return {
    atIndex: beforeCaret.length - query.length - 1,
    query
  }
}

// GitHub reports a bot's login with or without `[bot]`.
const comparableLogin = (login: string): string => login.toLowerCase().replace(/\[bot\]$/, '')

/** Puts the picked login over the typed one, including its part after a caret inside it. */
export function insertMentionLogin(
  value: string,
  caret: number,
  { atIndex, query }: MentionQuery,
  login: string,
  options: readonly MentionOption[]
): { value: string; caret: number } {
  // Chinese or Japanese text can follow a login without a space.
  const wholeRest = /^[\w-]*(?:\[bot\])?(?![\w\p{Script=Latin}\p{M}-]|\[bot\])/iu
  const rest = wholeRest.exec(value.slice(caret))?.[0] ?? ''
  const typed = comparableLogin(query + rest)
  // Any other word after the caret, as in `@octo|please`, is the person's own text and stays.
  const caretInLogin =
    rest !== '' && options.some((option) => comparableLogin(option.login) === typed)
  const suffix = !caretInLogin && /^\S/.test(value.slice(caret, caret + 1)) ? ' ' : ''
  const inserted = `${value.slice(0, atIndex)}@${login}${suffix}`
  const end = caretInLogin ? caret + rest.length : caret
  return { value: inserted + value.slice(end), caret: inserted.length }
}
