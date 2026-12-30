import { foldFinalSigma } from '#shared/file-listing/file-name-filter-tokens'
import {
  foldDottedI,
  LOWERCASE_DOTTED_I,
  mapNormalizedRange,
  mergeMatchRanges,
  normalizePaletteText,
  type MatchRange,
  type NormalizedText
} from '../../../../../../shared/palette-match/normalized-text'
import {
  createPaletteFallbackRank,
  type PaletteDocumentRank
} from '../../../../../../shared/palette-match/palette-document'
import type { PaletteQueryToken } from '../../../../../../shared/palette-match/palette-query'
import { NON_ASCII } from '../../../../../../shared/quick-open/quick-open-path-search'
import type { AgentMetadata } from './workspace-tab-agent-metadata'

/** Keep agent-text fallback last and outside token coverage; it preserves snippet search until structured evidence/performance contracts exist. */
const AGENT_SNIPPET_RANK: PaletteDocumentRank = createPaletteFallbackRank()
// Text below U+0300 (the first combining mark) is NFC-stable; V8 rejects this class on one-byte
// strings without a scan.
const MAY_CHANGE_UNDER_NFC = /[\u0300-\uffff]/
const NON_FINAL_I = /i./

export type WorkspaceTabAgentSnippetMatch = {
  text: string
  ranges: readonly MatchRange[]
  rank: PaletteDocumentRank
}

// A numeric result identifies the first missing token without allocating a miss object.
function coverTokens(
  haystack: string,
  tokens: readonly PaletteQueryToken[],
  folded: NormalizedText | null,
  retry?: { lowered: string; failedIndex: number }
): MatchRange[] | number | null {
  const ranges: MatchRange[] = []
  const plain = retry?.lowered ?? haystack
  let alternative = retry ? haystack : undefined
  for (const token of tokens) {
    if (token.isPunctuationOnly) {
      return null
    }
    let index = retry?.failedIndex === ranges.length ? -1 : plain.indexOf(token.text)
    if (index === -1 && token.text.includes('i')) {
      if (folded && !alternative && haystack.includes('\u0131')) {
        alternative = haystack.replace(/\u0131/g, 'i')
      }
      index = alternative?.indexOf(token.text) ?? -1
    }
    if (index === -1) {
      return ranges.length
    }
    const end = index + token.text.length
    ranges.push(folded ? mapNormalizedRange(folded, index, end) : { start: index, end })
  }
  return mergeMatchRanges(ranges)
}

function coverFoldedTokens(
  text: string,
  tokens: readonly PaletteQueryToken[]
): MatchRange[] | null {
  // Prefer each token's plain occurrence even when lowercasing changed the source offsets.
  const folded = normalizePaletteText(text, 'preserve')
  const result = coverTokens(folded.normalized, tokens, folded)
  return typeof result === 'number' ? null : result
}

function coverAllTokens(
  text: string,
  tokens: readonly PaletteQueryToken[],
  original?: { text: string; lowered: string; failedIndex: number }
): MatchRange[] | null {
  // Use cheap matching before full folding on long agent text rejected by structured matching.
  const lowered = foldFinalSigma(text.toLowerCase())
  if (lowered.length !== text.length) {
    return coverFoldedTokens(text, tokens)
  }
  // A retry may need folding for only one token. Search the original spelling first for each.
  const plain = coverTokens(lowered, tokens, null, original)
  if (plain === null) {
    return null
  }
  if (typeof plain !== 'number') {
    // Why: a range ending inside a decomposed İ splits its grapheme; folded ranges cover it whole.
    if (!plain.some((range) => lowered.startsWith(LOWERCASE_DOTTED_I, range.end - 1))) {
      return plain
    }
    return coverFoldedTokens(original?.text ?? text, tokens) ?? plain
  }
  const failedIndex = plain
  const failed = tokens[failedIndex].text
  if ((failed.includes('i') || NON_ASCII.test(failed)) && lowered.includes('\u0131')) {
    // A single i must be dotless after a miss. Otherwise check an unchanged fragment first.
    const literal =
      failed.indexOf('i') === failed.lastIndexOf('i')
        ? failed.replace('i', '\u0131')
        : failed.split('i', 2).find(Boolean)
    if (literal && !lowered.includes(literal) && !MAY_CHANGE_UNDER_NFC.test(lowered)) {
      return null
    }
    return coverAllTokens(text.replace(/\u0131/g, 'i'), tokens, { text, lowered, failedIndex })
  }
  const hasNonAsciiToken = tokens.some((token) => NON_ASCII.test(token.text))
  if (!hasNonAsciiToken && !NON_FINAL_I.test(failed)) {
    return null
  }
  const composed =
    !hasNonAsciiToken || !MAY_CHANGE_UNDER_NFC.test(text) ? text : text.normalize('NFC')
  if (composed === text && !hasLowercaseDottedI(lowered)) {
    return null
  }
  if (!hasNonAsciiToken) {
    for (let i = failedIndex + 1; i < tokens.length; i++) {
      const token = tokens[i]
      if (!NON_FINAL_I.test(token.text) && !lowered.includes(token.text)) {
        return null
      }
    }
  }
  // Why: a whole-string NFC + includes prefilter is cheap; per-character folding only runs on a hit.
  const composedLower = foldDottedI(
    composed === text ? lowered : foldFinalSigma(composed.toLowerCase())
  )
  return tokens.every((token) => composedLower.includes(token.text))
    ? coverFoldedTokens(original?.text ?? text, tokens)
    : null
}

// Why: the dot is rare, so a one-character scan rejects most text before the two-character search.
function hasLowercaseDottedI(lowered: string): boolean {
  const dot = lowered.indexOf('\u0307', 1)
  return dot !== -1 && lowered.includes(LOWERCASE_DOTTED_I, dot - 1)
}

export function matchWorkspaceTabAgentSnippet(
  agentMetadata: readonly AgentMetadata[],
  query: { tokens: readonly PaletteQueryToken[] }
): WorkspaceTabAgentSnippetMatch | null {
  const seen = new Set<string>()
  for (const source of ['snippetCandidates', 'textParts'] as const) {
    for (const metadata of agentMetadata) {
      for (const text of metadata[source]) {
        if (seen.has(text)) {
          continue
        }
        seen.add(text)
        const ranges = coverAllTokens(text, query.tokens)
        if (ranges) {
          return { text, ranges, rank: AGENT_SNIPPET_RANK }
        }
      }
    }
  }
  return null
}
