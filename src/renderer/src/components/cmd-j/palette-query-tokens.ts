import { normalizePaletteText } from '#shared/palette-match/normalized-text'
import { PALETTE_QUERY_MAX_TOKENS } from '#shared/palette-match/palette-query'

// Unicode spaces are already folded; only ASCII control whitespace remains to collapse.
function isCmdJPaletteWhitespace(code: number): boolean {
  return code === 32 || (code >= 9 && code <= 13)
}

// Reuse shared Unicode/case folding across sections; collapse runs locally without regex over untrusted input.
export function normalizeCmdJPaletteQuery(value: string): string {
  const folded = normalizePaletteText(value).normalized
  let normalized = ''
  let pendingWhitespace = false
  for (let index = 0; index < folded.length; index += 1) {
    if (isCmdJPaletteWhitespace(folded.charCodeAt(index))) {
      pendingWhitespace = normalized.length > 0
      continue
    }
    if (pendingWhitespace) {
      normalized += ' '
      pendingWhitespace = false
    }
    normalized += folded[index]
  }
  return normalized
}

// Count unique whitespace tokens like entity sections before bounding the punctuation-split scoring tokens separately.
export function isCmdJPaletteQueryOverTokenLimit(normalizedQuery: string): boolean {
  const seen = new Set<string>()
  for (const token of normalizedQuery.split(' ')) {
    if (!token) {
      continue
    }
    seen.add(token)
    if (seen.size > PALETTE_QUERY_MAX_TOKENS) {
      return true
    }
  }
  // Punctuation can expand one pasted token into hundreds; bound that per-candidate scoring cost too.
  return uniqueCmdJPaletteQueryTokens(normalizedQuery).length > PALETTE_QUERY_MAX_TOKENS
}

/** Deduplicate query tokens so repeated words cannot inflate a candidate’s score. */
export function uniqueCmdJPaletteQueryTokens(query: string): string[] {
  return [...new Set(tokenizeCmdJPaletteQuery(query))]
}

/** Pass one `normalizedByValue` to lists that repeat the same keywords, so each is folded once. */
export function uniqueNormalizedCmdJPaletteKeywords(
  values: readonly string[],
  normalizedByValue = new Map<string, string>()
): string[] {
  const unique = new Set<string>()
  for (const value of values) {
    let normalized = normalizedByValue.get(value)
    if (normalized === undefined) {
      normalized = normalizeCmdJPaletteQuery(value)
      normalizedByValue.set(value, normalized)
    }
    if (normalized) {
      unique.add(normalized)
    }
  }
  return [...unique]
}

// Keep whole Unicode words, vowel signs included (किताब), so localized queries cannot bypass coverage.
const CMD_J_PALETTE_WORD_RE = /[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu

function tokenizeCmdJPaletteQuery(value: string): string[] {
  return normalizePaletteText(value).normalized.match(CMD_J_PALETTE_WORD_RE) ?? []
}

// Reverse containment serves unsegmented Han/Kana/Hangul; Latin substring coincidences such as database/base must not score.
const UNSEGMENTED_SCRIPT_TOKEN_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u

function isUnsegmentedScriptToken(token: string): boolean {
  return UNSEGMENTED_SCRIPT_TOKEN_RE.test(token)
}

export function isCmdJPaletteSingleCharacterQuery(normalizedQuery: string): boolean {
  return (
    normalizedQuery.length < 2 ||
    (normalizedQuery.length === 2 &&
      normalizedQuery.codePointAt(0) !== normalizedQuery.charCodeAt(0))
  )
}

// One Han/Kana/Hangul character carries about as much as two Latin letters; one Latin letter matches nearly every row.
export function isCmdJPaletteQueryLongEnough(normalizedQuery: string): boolean {
  return (
    !isCmdJPaletteSingleCharacterQuery(normalizedQuery) || isUnsegmentedScriptToken(normalizedQuery)
  )
}

// One character also sits inside nearly every row (设 in 设置, the particle の), so it only counts at the start of a
// title, and as weak evidence that never takes the lead from a workspace.
export function keepCmdJPaletteTitleStartCandidates<T extends { title: string }>(
  normalizedQuery: string,
  candidates: readonly T[]
): readonly T[] {
  if (!isCmdJPaletteSingleCharacterQuery(normalizedQuery)) {
    return candidates
  }
  return candidates.filter((candidate) =>
    normalizeCmdJPaletteQuery(candidate.title).startsWith(normalizedQuery)
  )
}

// Ignore unmatched navigation filler such as “open” when measuring intent coverage.
const CMD_J_QUERY_FILLER_TOKENS = new Set([
  'a',
  'an',
  'and',
  'change',
  'edit',
  'for',
  'from',
  'go',
  'goto',
  'in',
  'into',
  'jump',
  'me',
  'my',
  'of',
  'on',
  'open',
  'please',
  'set',
  'show',
  'the',
  'to',
  'view',
  'with'
])

// Tokenize once per query; repeating folding/splitting for every candidate dominates ranking cost.
export function cmdJPaletteTokenScore(
  queryTokens: readonly string[],
  values: readonly string[]
): number {
  // Fold each value separately, then let one word scan handle all whitespace and separators.
  const candidateTokens =
    values
      .map((value) => normalizePaletteText(value).normalized)
      .join(' ')
      .match(CMD_J_PALETTE_WORD_RE) ?? []
  if (candidateTokens.length === 0) {
    return 0
  }

  let score = 0
  let meaningful = 0
  let covered = 0
  for (const queryToken of queryTokens) {
    let best = 0
    for (const candidateToken of candidateTokens) {
      if (candidateToken === queryToken) {
        best = 3
        break
      } else if (candidateToken.startsWith(queryToken)) {
        best = Math.max(best, 2)
      } else if (candidateToken.includes(queryToken)) {
        best = Math.max(best, 1)
      } else if (
        candidateToken.length >= 2 &&
        queryToken.includes(candidateToken) &&
        isUnsegmentedScriptToken(candidateToken)
      ) {
        // Unsegmented scripts need weak reverse containment: 终端设置 contains the 终端 keyword.
        best = Math.max(best, 1)
      }
    }
    score += best
    if (CMD_J_QUERY_FILLER_TOKENS.has(queryToken)) {
      continue
    }
    meaningful += 1
    if (best > 0) {
      covered += 1
    }
  }

  // Require majority coverage so a single matching word cannot dominate a multiword query.
  if (meaningful > 0 && covered * 2 <= meaningful) {
    return 0
  }
  return score
}
