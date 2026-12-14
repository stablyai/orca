import {
  createMarkdownFenceRangeCursor,
  createMarkdownFenceTracker,
  getMarkdownFenceRanges
} from '../../../../../../shared/markdown/markdown-fence-scanner'
import type { Lexer, Links, Token, Tokens } from 'marked'

type ReferenceLinkDefinition = {
  label: string
  title: string | null
  url: string
}

const REFERENCE_DEFINITION_PATTERN =
  /^ {0,3}\[([^\]]+)\]:[ \t]*(<[^>\n]+>|[^\s]+)(?:[ \t]+(?:"([^"]*)"|'([^']*)'|\(([^)]*)\)))?[ \t]*$/

function normalizeReferenceLabel(label: string): string {
  let normalized = ''
  let pendingWhitespace = false
  for (let index = 0; index < label.length; index += 1) {
    const code = label.charCodeAt(index)
    if (isMarkdownReferenceLabelWhitespace(code)) {
      pendingWhitespace = normalized.length > 0
      continue
    }
    if (pendingWhitespace) {
      normalized += ' '
      pendingWhitespace = false
    }
    normalized += label.charAt(index)
  }
  return normalized.toLowerCase()
}

// Large labels only need collapsed reference whitespace; avoid scanning them again with a full-string regex.
function isMarkdownReferenceLabelWhitespace(code: number): boolean {
  return (
    code === 32 ||
    (code >= 9 && code <= 13) ||
    code === 160 ||
    code === 5760 ||
    (code >= 8192 && code <= 8202) ||
    code === 8232 ||
    code === 8233 ||
    code === 8239 ||
    code === 8287 ||
    code === 12288 ||
    code === 65279
  )
}

function unwrapReferenceUrl(rawUrl: string): string {
  return rawUrl.startsWith('<') && rawUrl.endsWith('>') ? rawUrl.slice(1, -1) : rawUrl
}

function parseReferenceDefinition(line: string): ReferenceLinkDefinition | null {
  const match = line.match(REFERENCE_DEFINITION_PATTERN)
  if (!match) {
    return null
  }

  return {
    label: normalizeReferenceLabel(match[1]),
    url: unwrapReferenceUrl(match[2]),
    title: match[3] ?? match[4] ?? match[5] ?? null
  }
}

function splitReferenceDefinitions(content: string): {
  definitions: Map<string, ReferenceLinkDefinition>
  markdown: string
} {
  const definitions = new Map<string, ReferenceLinkDefinition>()
  const fence = createMarkdownFenceTracker()
  let markdown = ''

  forEachReferenceDefinitionLine(content, (line, newline) => {
    const isFenceLine = fence.consume(line)
    const definition = isFenceLine || fence.insideFence ? null : parseReferenceDefinition(line)
    if (definition) {
      definitions.set(definition.label, definition)
      return
    }

    markdown += line + newline
  })

  return { definitions, markdown }
}

function forEachReferenceDefinitionLine(
  content: string,
  visit: (line: string, newline: string) => void
): void {
  let lineStart = 0
  for (let index = 0; index <= content.length; index += 1) {
    const codeUnit = index < content.length ? content.charCodeAt(index) : 10
    if (index < content.length && codeUnit !== 10 && codeUnit !== 13) {
      continue
    }
    const hasLineEnding = index < content.length
    const hasCrLf = codeUnit === 13 && content.charCodeAt(index + 1) === 10
    const newline = hasLineEnding ? (hasCrLf ? '\r\n' : content[index]) : ''
    visit(content.slice(lineStart, index), newline)
    if (hasCrLf) {
      index += 1
    }
    lineStart = index + 1
  }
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

function formatInlineReferenceLink(text: string, definition: ReferenceLinkDefinition): string {
  const escapedUrl = definition.url.replace(/[()\\]/g, '\\$&')
  if (!definition.title) {
    return `[${text}](${escapedUrl})`
  }
  const escapedTitle = definition.title.replace(/["\\]/g, '\\$&')
  return `[${text}](${escapedUrl} "${escapedTitle}")`
}

function replaceReferenceLinks(
  markdown: string,
  definitions: Map<string, ReferenceLinkDefinition>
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
    if (afterText === '(') {
      result += markdown[index]
      index += 1
      continue
    }

    if (afterText === '[') {
      const closingLabelIndex = findClosingBracket(markdown, closingTextIndex + 2)
      if (closingLabelIndex !== -1) {
        const rawLabel = markdown.slice(closingTextIndex + 2, closingLabelIndex)
        const label = normalizeReferenceLabel(rawLabel || text)
        const definition = definitions.get(label)
        if (definition) {
          result += formatInlineReferenceLink(text, definition)
          index = closingLabelIndex + 1
          continue
        }
      }
    } else {
      const definition = definitions.get(normalizeReferenceLabel(text))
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

export function hasMarkdownReferenceDefinitionLines(content: string): boolean {
  return splitReferenceDefinitions(content).definitions.size > 0
}

// CommonMark rejects a bare destination whose unescaped parentheses don't balance; marked accepts it.
function hasUnbalancedBareDestination(definition: Tokens.Def): boolean {
  const labelEnd = findClosingBracket(definition.raw, definition.raw.indexOf('[') + 1)
  const destination = definition.raw
    .slice(labelEnd + 2)
    .trimStart()
    .split(/\s/, 1)[0]
  if (destination.startsWith('<')) {
    return false
  }
  let depth = 0
  for (let index = 0; index < destination.length; index += 1) {
    if (isEscaped(destination, index)) {
      continue
    }
    if (destination[index] === '(') {
      depth += 1
    } else if (destination[index] === ')') {
      depth -= 1
      if (depth < 0) {
        return true
      }
    }
  }
  return depth !== 0
}

function isDefinitionToken(token: Token): token is Tokens.Def {
  return token.type === 'def'
}

function countLineBreaks(text: string): number {
  let count = 0
  for (let index = text.indexOf('\n'); index !== -1; index = text.indexOf('\n', index + 1)) {
    count += 1
  }
  return count
}

/**
 * Read top-level definitions the way the Rich editor's marked parser does, so definition-shaped
 * text inside paragraphs, HTML blocks or code is left alone. The first definition of a label wins.
 */
function readTopLevelDefinitions(
  content: string,
  MarkdownLexer: typeof Lexer
): { definitions: Map<string, ReferenceLinkDefinition>; definitionLines: Set<number> } | null {
  // CommonMark allows tabs around a destination where marked only takes spaces. Same-length
  // swap, so token raws still line up with the source.
  const source = content
    .replace(/\r\n?/g, '\n')
    .replace(/^ {0,3}\[.*$/gm, (line) => line.replace(/\t/g, ' '))
  const lexer = new MarkdownLexer()
  // marked emits a def token only for the first definition of a label; forget labels so every
  // repeated definition is also a token and the token raws still cover the whole source.
  lexer.tokens.links = new Proxy<Links>(Object.create(null), { set: () => true })
  const definitions = new Map<string, ReferenceLinkDefinition>()
  const definitionLines = new Set<number>()
  let tokens: Token[]
  try {
    tokens = lexer.blockTokens(source)
  } catch {
    // Deeply nested containers can overflow marked's recursive lexer; keep the source as written.
    return null
  }
  let cursor = 0
  let line = 0
  for (const token of tokens) {
    if (!source.startsWith(token.raw, cursor)) {
      return null
    }
    if (isDefinitionToken(token) && !hasUnbalancedBareDestination(token)) {
      const { tag, href, title } = token
      const label = normalizeReferenceLabel(tag)
      if (!definitions.has(label)) {
        definitions.set(label, { label, url: href, title: title || null })
      }
      // Drop the definition's own lines; the blank lines marked folds into its raw stay.
      const ownLineCount = countLineBreaks(token.raw.replace(/\n+$/, '')) + 1
      for (let offset = 0; offset < ownLineCount; offset += 1) {
        definitionLines.add(line + offset)
      }
    }
    cursor += token.raw.length
    line += countLineBreaks(token.raw)
  }
  return cursor === source.length ? { definitions, definitionLines } : null
}

/** True when the Rich encoder would strip at least one definition from this content. */
export function hasMarkdownReferenceDefinitions(
  content: string,
  MarkdownLexer: typeof Lexer
): boolean {
  return (
    content.includes(']:') &&
    (readTopLevelDefinitions(content, MarkdownLexer)?.definitions.size ?? 0) > 0
  )
}

export function normalizeMarkdownReferenceLinks(
  content: string,
  MarkdownLexer: typeof Lexer
): string {
  // Every definition contains `]:`, so most documents skip the lexer entirely.
  if (!content.includes(']:')) {
    return content
  }
  const parsed = readTopLevelDefinitions(content, MarkdownLexer)
  if (!parsed || parsed.definitions.size === 0) {
    return content
  }

  let markdown = ''
  let line = 0
  forEachReferenceDefinitionLine(content, (text, newline) => {
    if (!parsed.definitionLines.has(line)) {
      markdown += text + newline
    }
    line += 1
  })

  // Inline shortcut references before Tiptap drops definitions, preserving links such as Linear issue mentions.
  return replaceReferenceLinks(markdown, parsed.definitions)
}
