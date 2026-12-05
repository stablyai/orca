import type { Links, marked } from 'marked'
import {
  createMarkdownFenceRangeCursor,
  findMarkdownLineEnd,
  getMarkdownFenceRanges
} from '../../../../../../shared/markdown/markdown-fence-scanner'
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

export function formatInlineReferenceLink(text: string, definition: Links[string]): string {
  // Escape Markdown punctuation and the closing delimiter while preserving Windows separators.
  const escapedUrl = definition.href.replace(/\\(?=[!-/:-@[-`{-~]|$)/g, '\\\\')
  const destination =
    /[\s<>]/.test(escapedUrl) || !hasBalancedDestination(escapedUrl)
      ? `<${escapedUrl.replace(/[<>]/g, '\\$&')}>`
      : escapedUrl
  if (!definition.title) {
    return `[${text}](${destination})`
  }
  const escapedTitle = definition.title.replace(/["\\]/g, '\\$&')
  return `[${text}](${destination} "${escapedTitle}")`
}

function normalizeReferenceLabel(label: string): string {
  return label.replace(/\s+/g, ' ').toLowerCase()
}

function replaceReferenceLinks(markdown: string, definitions: Links): string {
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
    const definitionLine = afterText === ':'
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

export function hasBalancedDestination(url: string): boolean {
  let depth = 0
  for (let index = 0; index < url.length; index += 1) {
    if (url[index] === '\\') {
      index += 1
    } else if (url[index] === '(') {
      depth += 1
    } else if (url[index] === ')' && --depth < 0) {
      return false
    }
  }
  return depth === 0
}

export function normalizeMarkdownReferenceLinks(content: string, parser: typeof marked): string {
  if (!content.includes(']:')) {
    return content
  }
  const lexer = new parser.Lexer()
  // Definitions are collected during block tokenization. Only lex() drains the inline queue.
  lexer.blockTokens(content.replace(/\r\n?/g, '\n'), lexer.tokens)
  const { links } = lexer.tokens
  return Object.keys(links).length ? replaceReferenceLinks(content, links) : content
}
