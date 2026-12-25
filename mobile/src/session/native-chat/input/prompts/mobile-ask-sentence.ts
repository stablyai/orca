import { parseMobileMarkdownTree } from '../../../../components/markdown/parsing/mobile-markdown-tree'
import { plainText } from '../../../../components/markdown/parsing/mobile-markdown-plain-text'

export type AskSentenceParts = { before: string; ask: string; after: string }

// A sentence's end, or a blank line. A lowercase word after the mark means the sentence goes on.
const SENTENCE_END =
  /[.!?…。！？]+["'”’»)\]*_」』）】]*(?=\s|$)(?!\s+\p{Ll})|[。！？]+(?!["'”’»)\]*_」』）】。！？]|\s+\p{Ll})|\n[^\S\n]*\n/gu
const ABBREVIATION = /(?:^|[\s(])(?:e\.g|i\.e|vs|cf|approx|dr|mrs?|ms|st)\.$/i

/** An agent's question cut around the last sentence that asks; null where a cut would lose Markdown. */
export function splitAskingSentence(question: string): AskSentenceParts | null {
  const text = question.trim()
  let from = 0
  let cut: { start: number; end: number } | null = null
  for (const match of text.matchAll(SENTENCE_END)) {
    const end = match.index + match[0].length
    if (ABBREVIATION.test(text.slice(Math.max(0, end - 8), end))) {
      continue
    }
    if (/[?？]/.test(match[0])) {
      cut = { start: from, end }
    }
    from = end
  }
  if (!cut || parse(text).children.some((block) => block.type !== 'paragraph')) {
    return null
  }
  const before = text.slice(0, cut.start).trim()
  const ask = text.slice(cut.start, cut.end).trim()
  const after = text.slice(cut.end).trim()
  // A cut inside bold, a link or code reads differently from the whole.
  return [before, ask, after].map(drawnText).join('') === drawnText(text)
    ? { before, ask, after }
    : null
}

const parse = (text: string) => parseMobileMarkdownTree(text, false, true)
const drawnText = (text: string): string => plainText(parse(text)).replace(/\s/g, '')
