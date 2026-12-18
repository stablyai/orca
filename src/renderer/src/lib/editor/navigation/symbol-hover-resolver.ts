import { areSameFilePaths } from './definition-candidate-ranking'
import { extractImportSpecifierAtColumn } from './import-path-resolver'
import { resolveGrammarForFile } from './language-grammar-registry'
import {
  resolveSymbolDefinitions,
  type DefinitionSearchHost,
  type ResolveDefinitionRequest,
  type SymbolDefinitionTarget
} from './symbol-definition-resolver'
import { isIdentifierAtPosition } from './navigation-worker-client'
import { ellipsizeCodeUnits } from '../../../../../shared/text/surrogate-safe-text-slice'

export type SymbolHoverPreview = {
  /** Declaration signature snippet (without body). */
  signature: string
  /** Optional preceding doc comment / JSDoc / docstring lines. */
  docComment: string | null
  /** Target file's worktree-relative path + 1-based line. */
  locationLabel: string
  /** Target Monaco language id for syntax-colored code fence. */
  fenceLanguage: string
}

const MAX_SIGNATURE_LINES = 6
const MAX_DOC_COMMENT_LINES = 12
const MAX_SIGNATURE_CHARS = 600
const MAX_DOC_COMMENT_CHARS = 1200
const MAX_LINE_WINDOW_BEFORE = MAX_DOC_COMMENT_LINES + 6

/** Slices only the small window of lines around `line` (1-based) without splitting the entire file. */
function extractLineWindow(
  sourceText: string,
  targetLine: number
): { lines: string[]; targetIdx: number } | null {
  if (targetLine < 1) {
    return null
  }
  const startLine = Math.max(1, targetLine - MAX_LINE_WINDOW_BEFORE)
  const endLine = targetLine + MAX_SIGNATURE_LINES - 1
  const lines: string[] = []
  let currentLine = 1
  let pos = 0

  while (pos <= sourceText.length && currentLine <= endLine) {
    const nextLf = sourceText.indexOf('\n', pos)
    const lineEnd = nextLf === -1 ? sourceText.length : nextLf
    if (currentLine >= startLine) {
      const raw = sourceText.slice(pos, lineEnd)
      lines.push(raw.endsWith('\r') ? raw.slice(0, -1) : raw)
    }
    if (nextLf === -1) {
      break
    }
    pos = nextLf + 1
    currentLine += 1
  }

  const targetIdx = targetLine - startLine
  if (targetIdx < 0 || targetIdx >= lines.length) {
    return null
  }
  return { lines, targetIdx }
}

/** Extracts a concise, bounded declaration signature + preceding doc comment at `line` (1-based). `requireHeaderTerminator` reads on to `{`, `}` or `;` (Solidity puts modifiers and `returns` on their own lines). */
export function extractDeclarationSnippet(
  sourceText: string,
  line: number,
  requireHeaderTerminator = false
): { signature: string; docComment: string | null } | null {
  const windowData = extractLineWindow(sourceText, line)
  if (!windowData) {
    return null
  }
  const { lines, targetIdx: startIdx } = windowData

  // Collect declaration signature lines up to the body opening (`{`, `=>`, or balanced `)`).
  const sigLines: string[] = []
  let openParens = 0
  let seenParen = false
  let totalChars = 0

  for (let i = startIdx; i < Math.min(lines.length, startIdx + MAX_SIGNATURE_LINES); i += 1) {
    const trimmed = lines[i].trimEnd()
    if (i > startIdx && trimmed.trim() === '') {
      break
    }
    const remaining = MAX_SIGNATURE_CHARS - totalChars
    if (remaining <= 0) {
      break
    }
    const bounded = ellipsizeCodeUnits(trimmed, remaining)
    sigLines.push(bounded)
    totalChars += bounded.length

    for (const ch of bounded) {
      if (ch === '(') {
        openParens += 1
        seenParen = true
      } else if (ch === ')') {
        openParens = Math.max(0, openParens - 1)
      }
    }

    const continuesNextLine =
      bounded.endsWith('(') ||
      bounded.endsWith(',') ||
      bounded.endsWith('=') ||
      bounded.endsWith('|')
    const endsHeader = requireHeaderTerminator
      ? /[{};]\s*(?:\/\/.*)?$/.test(bounded)
      : bounded.endsWith('{') ||
        bounded.endsWith(';') ||
        bounded.endsWith(':') ||
        bounded.endsWith('=>') ||
        (i === startIdx && !continuesNextLine)
    const closesHeader = (!seenParen || openParens === 0) && endsHeader

    if (closesHeader || totalChars >= MAX_SIGNATURE_CHARS) {
      break
    }
  }

  const dedentedSig = dedentLines(sigLines)
    .join('\n')
    .replace(/\s*\{\s*$/, '')
    .trim()
  if (!dedentedSig) {
    return null
  }

  const docComment = extractPrecedingDocComment(lines, startIdx)
  return { signature: dedentedSig, docComment }
}

function extractPrecedingDocComment(lines: readonly string[], declIdx: number): string | null {
  let end = declIdx - 1
  // Skip decorator / attribute lines (`@foo`, `#[derive(...)]`) directly above the declaration.
  while (end >= 0 && /^\s*(?:@[\w.]+|#\[)/.test(lines[end])) {
    end -= 1
  }
  if (end < 0) {
    return null
  }

  const last = lines[end].trim()
  if (!last) {
    return null
  }

  // Block doc comment (`/** ... */` or `/* ... */`).
  if (last.endsWith('*/')) {
    const block: string[] = []
    for (let i = end; i >= Math.max(0, end - MAX_DOC_COMMENT_LINES + 1); i -= 1) {
      const text = lines[i].trim()
      block.unshift(text)
      if (text.startsWith('/*')) {
        return cleanDocComment(block)
      }
    }
    return null
  }

  // Contiguous line comments (`///`, `//`, `#`).
  if (/^(?:\/\/\/?|#)/.test(last)) {
    const block: string[] = []
    for (let i = end; i >= Math.max(0, end - MAX_DOC_COMMENT_LINES + 1); i -= 1) {
      const text = lines[i].trim()
      if (!/^(?:\/\/\/?|#)/.test(text)) {
        break
      }
      block.unshift(text)
    }
    return cleanDocComment(block)
  }

  return null
}

function cleanDocComment(lines: readonly string[]): string | null {
  const cleaned = lines
    .map((line) =>
      line
        .replace(/^\/\*\*?/, '')
        .replace(/\*\/$/, '')
        .replace(/^\s*\*\s?/, '')
        .replace(/^(?:\/\/\/?|#)\s?/, '')
        .trimEnd()
    )
    .filter((line, idx, arr) => !(line.trim() === '' && (idx === 0 || idx === arr.length - 1)))
    .join('\n')
    .trim()
  if (!cleaned) {
    return null
  }
  return ellipsizeCodeUnits(cleaned, MAX_DOC_COMMENT_CHARS)
}

function dedentLines(lines: readonly string[]): string[] {
  let minIndent = Infinity
  for (const line of lines) {
    if (line.trim().length === 0) {
      continue
    }
    const indent = line.length - line.trimStart().length
    if (indent < minIndent) {
      minIndent = indent
    }
  }
  if (!Number.isFinite(minIndent) || minIndent === 0) {
    return [...lines]
  }
  return lines.map((line) => line.slice(minIndent))
}

/** Resolves an honest hover preview from same-file or explicitly imported definitions (no workspace ripgrep spam). */
export async function resolveSymbolHoverPreview(
  request: ResolveDefinitionRequest,
  host: DefinitionSearchHost,
  detectFenceLanguage: (relativePath: string) => string,
  cachedContents?: ReadonlyMap<string, string>
): Promise<SymbolHoverPreview | null> {
  if (!request.symbolName || request.symbolName.length < 2 || /^\d/.test(request.symbolName)) {
    return null
  }
  if (request.signal?.aborted) {
    return null
  }

  const grammar = resolveGrammarForFile(
    request.relativePath || request.filePath,
    request.languageId
  )
  if (!grammar) {
    return null
  }

  // Skip hover on quoted import paths so hovering `'./foo'` does not show line 1 as a signature.
  if (
    extractImportSpecifierAtColumn(request.lineText, request.column, grammar.family, {
      allowNonRelative: grammar.family === 'ecmascript'
    })
  ) {
    return null
  }

  // Bail immediately on keywords, comments, strings, and literals before resolving imports.
  const isIdent = await isIdentifierAtPosition(
    grammar.id,
    request.sourceText,
    request.lineNumber,
    request.column
  )
  if (!isIdent || request.signal?.aborted) {
    return null
  }

  const targets = await resolveSymbolDefinitions(
    {
      ...request,
      passive: true,
      disableWorkspaceSearch: true,
      stopIfCursorOnOwnDefinition: true
    },
    host
  )
  if (request.signal?.aborted || targets.length === 0) {
    return null
  }

  const primary: SymbolDefinitionTarget = targets[0]
  // A module has no declaration line, so line 1 would render as a fake signature.
  if (primary.isModule) {
    return null
  }
  const isSameFile =
    areSameFilePaths(primary.filePath, request.filePath, request.worktreePath) ||
    areSameFilePaths(primary.relativePath, request.relativePath, request.worktreePath)
  if (isSameFile && primary.line === request.lineNumber) {
    return null
  }

  let targetText: string | null = null
  if (isSameFile) {
    targetText = request.sourceText
  } else {
    const cached = cachedContents?.get(primary.filePath)
    if (cached !== undefined) {
      targetText = cached
    } else {
      const read = await host.readFile(primary.filePath).catch(() => null)
      if (read && !read.isBinary) {
        targetText = read.content
      }
    }
  }

  if (!targetText || request.signal?.aborted) {
    return null
  }

  const isSolidity = resolveGrammarForFile(primary.relativePath)?.family === 'solidity'
  const snippet = extractDeclarationSnippet(targetText, primary.line, isSolidity)
  if (!snippet) {
    return null
  }

  return {
    signature: snippet.signature,
    docComment: snippet.docComment,
    locationLabel: `${primary.relativePath}:${primary.line}`,
    fenceLanguage: detectFenceLanguage(primary.relativePath)
  }
}

const SAFE_FENCE_LANGUAGE = /^[a-z0-9_+-]+$/i
const MARKDOWN_ESCAPE_PATTERN = /([\\`*_{}[\]()#+\-.!<>|])/g

function escapeMarkdownPlainText(text: string): string {
  return text.replace(MARKDOWN_ESCAPE_PATTERN, '\\$1')
}

function longestBacktickRun(text: string): number {
  let max = 0
  let current = 0
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '`') {
      current += 1
      if (current > max) {
        max = current
      }
    } else {
      current = 0
    }
  }
  return max
}

/** Formats hover preview into Markdown blocks safe against fence breakouts, remote image beacons, and link injection. */
export function formatHoverMarkdownBlocks(preview: SymbolHoverPreview): string[] {
  const fence = '`'.repeat(Math.max(3, longestBacktickRun(preview.signature) + 1))
  const safeLang = SAFE_FENCE_LANGUAGE.test(preview.fenceLanguage) ? preview.fenceLanguage : ''
  const blocks = [`${fence}${safeLang}\n${preview.signature}\n${fence}`]
  if (preview.docComment) {
    blocks.push(escapeMarkdownPlainText(preview.docComment))
  }
  blocks.push(`*${escapeMarkdownPlainText(preview.locationLabel)}*`)
  return blocks
}
