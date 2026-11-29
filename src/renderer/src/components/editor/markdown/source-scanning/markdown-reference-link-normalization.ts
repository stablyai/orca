import type { Links, Token, Tokens, TokensList, marked } from 'marked'
import {
  createMarkdownFenceRangeCursor,
  findMarkdownLineEnd,
  getMarkdownFenceRanges
} from '../../../../../../shared/markdown/markdown-fence-scanner'
import { RichMarkdownTokenizer } from '../../rich-markdown/document/tiptap-marked-facade'

type ReferenceSourceSpan = {
  start: number
  end: number
  kind: 'definition' | 'literal' | 'comment'
}

function readReferenceSource(content: string, parser: typeof marked) {
  const spans: ReferenceSourceSpan[] = []
  const addSpan = (source: string, raw: string, kind: ReferenceSourceSpan['kind']) => {
    const start = content.length - source.length
    spans.push({ start, end: start + raw.length, kind })
  }
  let atDocumentRoot = false
  let keepDefinitions = false
  const tokenizer = new (class extends RichMarkdownTokenizer {
    protected referenceDefinition(source: string, token: Tokens.Def, valid: boolean) {
      if (!atDocumentRoot) {
        keepDefinitions ||= valid
      } else {
        // The def tokenizer sees duplicates that Marked consumes without emitting a token.
        const previous = this.lexer.tokens.at(-1)?.type
        if (!valid || (previous !== 'paragraph' && previous !== 'text')) {
          addSpan(source, token.raw, valid ? 'definition' : 'literal')
        }
      }
      return super.referenceDefinition(source, token, valid)
    }

    html(source: string) {
      const token = super.html(source)
      if (token?.raw.trimStart().startsWith('<!--')) {
        keepDefinitions ||= !atDocumentRoot
        if (atDocumentRoot) {
          addSpan(source, token.raw, 'comment')
        }
      }
      return token
    }
  })()

  const lexer = new (class extends parser.Lexer {
    blockTokens(source: string, tokens?: TokensList, clipped?: boolean): TokensList
    blockTokens(source: string, tokens?: Token[], clipped?: boolean): Token[]
    blockTokens(source: string, tokens?: Token[], clipped?: boolean): Token[] {
      const previous = atDocumentRoot
      atDocumentRoot = tokens === this.tokens
      try {
        return super.blockTokens(source, tokens, clipped)
      } finally {
        atDocumentRoot = previous
      }
    }
  })({ gfm: true, tokenizer })

  const { links } = lexer.lex(content)
  return { links, spans, keepDefinitions }
}

function isEscaped(content: string, index: number): boolean {
  let backslashCount = 0
  for (let cursor = index - 1; cursor >= 0 && content[cursor] === '\\'; cursor -= 1) {
    backslashCount += 1
  }
  return backslashCount % 2 === 1
}

function findClosingBracket(content: string, start: number): number {
  for (let index = start; index < content.length; index += 1) {
    if (content[index] === ']' && !isEscaped(content, index)) {
      return index
    }
  }
  return -1
}

function formatInlineReferenceLink(text: string, definition: Links[string]): string {
  const escapedUrl = definition.href.replace(/[()\\]/g, '\\$&')
  if (!definition.title) {
    return `[${text}](${escapedUrl})`
  }
  const escapedTitle = definition.title.replace(/["\\]/g, '\\$&')
  return `[${text}](${escapedUrl} "${escapedTitle}")`
}

function normalizeReferenceLabel(label: string): string {
  return label.replace(/\s+/g, ' ').toLowerCase()
}

function startsDefinitionLine(source: string, start: number): boolean {
  let index = start
  while (start - index < 3 && source[index - 1] === ' ') {
    index -= 1
  }
  return index === 0 || source[index - 1] === '\n' || source[index - 1] === '\r'
}

function replaceReferenceLinks(
  markdown: string,
  definitions: Links,
  keepDefinitions: boolean
): string {
  let result = ''
  let index = 0
  const isInsideFence = createMarkdownFenceRangeCursor(getMarkdownFenceRanges(markdown))

  while (index < markdown.length) {
    if (isInsideFence(index) || markdown[index] !== '[' || isEscaped(markdown, index)) {
      result += markdown[index]
      index += 1
      continue
    }

    const closingTextIndex = findClosingBracket(markdown, index + 1)
    if (closingTextIndex === -1) {
      result += markdown[index]
      index += 1
      continue
    }

    const text = markdown.slice(index + 1, closingTextIndex)
    const afterText = markdown[closingTextIndex + 1]
    const definitionLine =
      afterText === ':' && (keepDefinitions || startsDefinitionLine(markdown, index))
    if (definitionLine || afterText === '(') {
      const end = definitionLine ? findMarkdownLineEnd(markdown, closingTextIndex) : index + 1
      result += markdown.slice(index, end)
      index = end
      continue
    }

    if (afterText === '[') {
      const closingLabelIndex = findClosingBracket(markdown, closingTextIndex + 2)
      if (closingLabelIndex !== -1) {
        const rawLabel = markdown.slice(closingTextIndex + 2, closingLabelIndex)
        const label = normalizeReferenceLabel(rawLabel || text)
        const definition = definitions[label]
        if (definition) {
          result += formatInlineReferenceLink(text, definition)
          index = closingLabelIndex + 1
          continue
        }
      }
    } else {
      const definition = definitions[normalizeReferenceLabel(text)]
      if (definition) {
        result += formatInlineReferenceLink(text, definition)
        index = closingTextIndex + 1
        continue
      }
    }

    result += markdown[index]
    index += 1
  }

  return result
}

export function normalizeMarkdownReferenceLinks(content: string, parser: typeof marked): string {
  if (!content.includes(']:')) {
    return content
  }
  const { links, spans, keepDefinitions } = readReferenceSource(
    content.replace(/\r\n?/g, '\n'),
    parser
  )
  if (!Object.keys(links).length && !spans.some((span) => span.kind === 'literal')) {
    return content
  }

  // Marked normalizes CRLF and strips container prefixes. Leave container definitions to the parser.
  const crlf = content.matchAll(/\r\n/g)
  let nextCrLf = crlf.next().value?.index
  let extra = 0
  const originalOffset = (offset: number): number => {
    while (nextCrLf !== undefined && nextCrLf < offset + extra) {
      extra += 1
      nextCrLf = crlf.next().value?.index
    }
    return offset + extra
  }
  const inline = (source: string) => replaceReferenceLinks(source, links, keepDefinitions)
  let result = ''
  let offset = 0
  for (const span of spans) {
    const start = originalOffset(span.start)
    const end = originalOffset(span.end)
    result += inline(content.slice(offset, start))
    const raw = content.slice(start, end)
    if (span.kind === 'literal') {
      result += raw.replace('[', '\\[')
    } else if (span.kind === 'comment' || keepDefinitions) {
      result += raw
    }
    offset = end
  }
  return result + inline(content.slice(offset))
}
