import { areSameFilePaths } from './definition-candidate-ranking'
import { extractPrecedingDocComment } from './hover-doc-comment'
import { countOpenParens } from './hover-signature-parens'
import { extractImportSpecifierAtColumn } from './import-path-resolver'
import { resolveGrammarForFile, type LanguageFamilyId } from './language-grammar-registry'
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

// Only a header that clearly goes on may pass this; a value or the next member stops here.
const USUAL_SIGNATURE_LINES = 6
const USUAL_SIGNATURE_CHARS = 600
const MAX_SIGNATURE_LINES = 40
const MAX_SIGNATURE_CHARS = 2000
// `const x = create(` opens a call, whose arguments can hold a whole body.
const INITIALIZER_CALL =
  /^[^(]*(?:=|:\s)\s*(?:await\s+|new\s+)?(?!async\b|function\b)[\w$.]+\s*(?:<[^()]*>)?\s*\(/
// Outside JavaScript, `x = (` opens a value rather than an arrow function's parameters.
const PARENTHESIZED_VALUE = /^[^(]*=\s*\(/
const HEADER_CONTINUATION = /^\s*(?:[|&](?![|&])|(?:where|throws)\b)/
const UNFINISHED_WHERE_CLAUSE = /\n\s*where(?:\s[^]*,)?$/
// Why: in C-family and JS/TS files `#` starts a directive or a private field, never a comment.
const HASH_COMMENT_FAMILIES: ReadonlySet<LanguageFamilyId> = new Set([
  'python',
  'ruby',
  'bash',
  'php'
])

/** Extracts a concise, bounded declaration signature + preceding doc comment at `line` (1-based). */
export function extractDeclarationSnippet(
  sourceText: string,
  line: number,
  family: LanguageFamilyId = 'ecmascript'
): { signature: string; docComment: string | null } | null {
  if (line < 1) {
    return null
  }
  let declarationStart = 0
  for (let i = 1; i < line; i++) {
    const lf = sourceText.indexOf('\n', declarationStart)
    if (lf === -1) {
      return null
    }
    declarationStart = lf + 1
  }

  // Collect declaration signature lines up to the body opening (`{`, `=>`, or balanced `)`).
  const sigLines: string[] = []
  let totalChars = 0
  let openParens = 0
  let hasClosedParens = false
  let isCut = false

  let pos = declarationStart
  for (let i = 0; pos <= sourceText.length; i += 1) {
    const lf = sourceText.indexOf('\n', pos)
    const end = lf === -1 ? sourceText.length : lf
    const trimmed = sourceText.slice(pos, end).trimEnd()
    pos = end + 1
    if (i > 0 && trimmed.trim() === '') {
      isCut = openParens > 0
      break
    }
    const bounded = ellipsizeCodeUnits(
      trimmed,
      Math.min(USUAL_SIGNATURE_CHARS, MAX_SIGNATURE_CHARS - totalChars)
    )
    sigLines.push(bounded)
    totalChars += bounded.length

    const continuesNextLine =
      bounded.endsWith('(') ||
      bounded.endsWith(',') ||
      bounded.endsWith('=') ||
      bounded.endsWith('|')
    const header = sigLines.join('\n')
    openParens = countOpenParens(header, family)
    const closesHeader =
      openParens === 0 &&
      (bounded.endsWith('{') ||
        bounded.endsWith(';') ||
        bounded.endsWith(':') ||
        bounded.endsWith('=>') ||
        (i === 0 && !continuesNextLine))
    if (closesHeader) {
      // Type parameters on their own lines are not followed.
      isCut = bounded.endsWith('<')
      break
    }
    hasClosedParens ||= openParens === 0 && header.includes(')')

    const isFull =
      bounded !== trimmed || i + 1 >= MAX_SIGNATURE_LINES || totalChars >= MAX_SIGNATURE_CHARS
    if (isFull || i + 1 >= USUAL_SIGNATURE_LINES || totalChars >= USUAL_SIGNATURE_CHARS) {
      const goesOn =
        openParens > 0
          ? // Parentheses that open after the first ones close belong to the next member.
            !hasClosedParens && !opensValue(header, family)
          : continuesOnNextLine(header, sourceText, pos)
      if (isFull || !goesOn) {
        // After an enum member, a comma only leads to the next member.
        isCut = goesOn || openParens > 0 || (continuesNextLine && !sigLines[0].endsWith(','))
        break
      }
    }
  }

  const dedentedSig = dedentLines(sigLines)
    .join('\n')
    .replace(/\s*\{\s*$/, '')
    .trim()
  if (!dedentedSig) {
    return null
  }

  const docComment = extractPrecedingDocComment(
    sourceText,
    declarationStart,
    HASH_COMMENT_FAMILIES.has(family),
    family
  )
  const signature = isCut && !dedentedSig.endsWith('…') ? `${dedentedSig}\n…` : dedentedSig
  return { signature, docComment }
}

function opensValue(header: string, family: LanguageFamilyId): boolean {
  return (
    INITIALIZER_CALL.test(header) || (family !== 'ecmascript' && PARENTHESIZED_VALUE.test(header))
  )
}

/** Finds a union member or a `where` or `throws` clause after the parentheses close. */
function continuesOnNextLine(header: string, sourceText: string, nextPos: number): boolean {
  const lf = sourceText.indexOf('\n', nextPos)
  const nextLine = sourceText.slice(nextPos, lf === -1 ? undefined : lf)
  return HEADER_CONTINUATION.test(nextLine) || UNFINISHED_WHERE_CLAUSE.test(header)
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

  const targetFamily = (resolveGrammarForFile(primary.relativePath) ?? grammar).family
  const snippet = extractDeclarationSnippet(targetText, primary.line, targetFamily)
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
