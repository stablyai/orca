import type { Token } from 'marked'
import { knowledgeMarkdown, boundedKnowledgeMarkdown } from './knowledge-markdown-parser'

export type KnowledgeLinkSpan = {
  href: string
  raw: string
  label: string
  start: number
  verbatim: boolean
  inline: boolean
}

export function knowledgeLinkSpans(body: string): KnowledgeLinkSpan[] {
  const spans: KnowledgeLinkSpan[] = []
  let at = 0
  const locate = (raw: string) => {
    const line = raw.split('\n', 1)[0]!
    const found = body.indexOf(line, at)
    const start = found === -1 ? at : found
    const verbatim = found !== -1 && body.startsWith(raw, start)
    at = start + (verbatim ? raw.length : line.length)
    return { start, verbatim }
  }
  const visit = (tokens: readonly Token[]) => {
    for (const token of tokens) {
      if (token.type === 'link') {
        spans.push({
          href: token.href,
          raw: token.raw,
          label: token.text,
          inline: token.raw.startsWith(`[${token.text}](`) && token.raw.endsWith(')'),
          ...locate(token.raw)
        })
      } else if (token.type === 'wikilink') {
        spans.push({
          href: `#wiki=${encodeURIComponent(String(token.target))}`,
          raw: token.raw,
          label: String(token.label),
          inline: false,
          ...locate(token.raw)
        })
      } else if (token.type === 'list') {
        visit(token.items)
      } else if (token.type === 'table') {
        for (const cell of [...token.header, ...token.rows.flat()]) {
          visit(cell.tokens)
        }
      } else if ('tokens' in token && token.tokens && token.type !== 'image') {
        visit(token.tokens)
      } else {
        locate(token.raw)
      }
    }
  }
  let generated = false
  for (const token of knowledgeMarkdown.lexer(boundedKnowledgeMarkdown(body))) {
    if (
      token.type === 'html' &&
      /^\s*<!--\s*(?:knowledge:)?backlinks:start\s*-->\s*$/i.test(token.raw)
    ) {
      generated = true
    } else if (
      token.type === 'html' &&
      /^\s*<!--\s*(?:knowledge:)?backlinks:end\s*-->\s*$/i.test(token.raw)
    ) {
      generated = false
      locate(token.raw)
      continue
    }
    if (generated) {
      locate(token.raw)
    } else {
      visit([token])
    }
  }
  return spans
}
