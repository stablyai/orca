// unicode61 indexes an unspaced CJK run as one token, so a word inside it is unsearchable. Shadow
// each CJK letter as its own token in identifiers; a phrase of them then matches any substring.

/** One unicode61 token under this index's tokenchars, so queries and shadows split text as FTS5 does. */
export const INDEX_TOKEN = /[\p{L}\p{N}\p{M}\p{Co}_./+-]+/gu

// Script_Extensions covers 々, ー, and halfwidth ﾞ; the letter/number check keeps out 、。「」.
const CJK_LETTER = /(?=[\p{L}\p{N}])[\p{scx=Han}\p{scx=Hira}\p{scx=Kana}\p{scx=Hang}]/u

/** Indexed as its own token between raw tokens so a shadow phrase cannot span them. */
export const CJK_SHADOW_SEPARATOR = '\uE002'

export function hasCjk(text: string): boolean {
  return CJK_LETTER.test(text)
}

/** Each CJK letter alone and each other run whole, so index and query split a token identically. */
export function cjkShadowTokens(token: string): string[] {
  const tokens: string[] = []
  let other = ''
  for (const point of token.normalize('NFC')) {
    const cjk = CJK_LETTER.test(point)
    if (other && (cjk || point === CJK_SHADOW_SEPARATOR)) {
      tokens.push(other)
      other = ''
    }
    if (cjk) {
      tokens.push(point)
    } else if (point !== CJK_SHADOW_SEPARATOR) {
      other += point
    }
  }
  if (other) {
    tokens.push(other)
  }
  return tokens
}

export function cjkShadowText(text: string): string {
  if (!hasCjk(text)) {
    return ''
  }
  const parts: string[] = []
  for (const [token] of text.matchAll(INDEX_TOKEN)) {
    if (!hasCjk(token)) {
      continue
    }
    const tokens = cjkShadowTokens(token)
    // A lone NFC letter is already indexed as itself in the prose column.
    if (tokens.length > 1 || tokens[0] !== token) {
      parts.push(tokens.join(' '))
    }
  }
  return parts.join(` ${CJK_SHADOW_SEPARATOR} `)
}

export function withCjkShadow(identifiers: string, shadow: string): string {
  return identifiers && shadow
    ? `${identifiers} ${CJK_SHADOW_SEPARATOR} ${shadow}`
    : identifiers || shadow
}

export function hasCjkShadow(identifiers: string, shadow: string): boolean {
  return identifiers === shadow || identifiers.endsWith(` ${CJK_SHADOW_SEPARATOR} ${shadow}`)
}
