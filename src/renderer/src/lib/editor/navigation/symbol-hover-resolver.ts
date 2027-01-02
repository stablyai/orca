import { areSameFilePaths } from './definition-candidate-ranking'
import { extractPrecedingDocComment } from './hover-doc-comment'
import { extractPythonDocstring } from './hover-python-docstring'
import {
  blankNonCode,
  countOpenParens,
  findSignatureHeaderBounds,
  stripNonCode
} from './hover-signature-parens'
import { extractImportSpecifierAtColumn } from './import-path-resolver'
import { resolveGrammarForFile, type LanguageFamilyId } from './language-grammar-registry'
import {
  resolveSymbolDefinitions,
  type DefinitionSearchHost,
  type ResolveDefinitionRequest,
  type SymbolDefinitionTarget
} from './symbol-definition-resolver'
import { isIdentifierAtPosition } from './navigation-worker-client'
import { ellipsizeCodeUnits } from '#shared/text/surrogate-safe-text-slice'

type SymbolHoverPreview = {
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
const MAX_SIGNATURE_CHARS = 600
const MAX_PARAMETER_LIST_LINES = 40
const MAX_PARAMETER_LIST_CHARS = 2000
const EXTENDS_OR_IMPLEMENTS_CLAUSE = /^[ \t]*(?:extends|implements)\s/
const WHERE_CLAUSE = /^[ \t]*where\s/
const HEADER_CLAUSE: Partial<Record<LanguageFamilyId, RegExp>> = {
  ecmascript: EXTENDS_OR_IMPLEMENTS_CLAUSE,
  java: EXTENDS_OR_IMPLEMENTS_CLAUSE,
  php: EXTENDS_OR_IMPLEMENTS_CLAUSE,
  rust: WHERE_CLAUSE,
  csharp: WHERE_CLAUSE
}
const HEADER_END = /[;{}]$/
const LEADING_ATTRIBUTES = /^\s*(?:(?:#?\[[^\]]*\]|@[\w.]+(?:\([^)]*\))?)\s*)+/
const SINGLE_LINE_CLAUSE_HEADER: Partial<Record<LanguageFamilyId, RegExp>> = {
  ecmascript: /^[ \t]*(?:(?:export|default|declare|abstract)\s+)*(?:class(?:\s|$)|interface\s)/,
  java: /^[ \t]*(?:(?:public|protected|private|abstract|static|final|sealed|non-sealed|strictfp)\s+)*(?:class|interface|enum|record)\s/,
  php: /^[ \t]*(?:(?:abstract|final|readonly)\s+)*(?:class|interface|enum)\s/,
  rust: /^[ \t]*(?:(?:pub(?:\([^)]*\))?|default|const|async|unsafe|extern)\s+)*(?:fn|struct|enum|trait|type|union)\s/,
  csharp:
    /^[ \t]*(?:(?:public|private|protected|internal|static|abstract|sealed|partial|readonly|ref|unsafe|new|file)\s+)*(?:class|struct|interface|record|delegate)\s/
}
const CSHARP_NON_DECLARATION =
  /^(?:return|throw|yield|await|from|join|let|var|const|case|if|while|for|foreach|switch|catch)\b/
const CSHARP_GENERIC_METHOD_NAME = /[ \t][\p{L}_@][\p{L}\p{N}_.@]*<[\p{L}\p{N}_,\s@[\]]+>$/u
// Why: in C-family and JS/TS files `#` starts a directive or a private field, never a comment.
const HASH_COMMENT_FAMILIES: ReadonlySet<LanguageFamilyId> = new Set([
  'python',
  'ruby',
  'bash',
  'php'
])

/** Offset where the 1-based `line` starts, or null past the end of the text. */
function lineStartOffset(sourceText: string, line: number): number | null {
  if (line < 1) {
    return null
  }
  let start = 0
  for (let i = 1; i < line; i++) {
    const lf = sourceText.indexOf('\n', start)
    if (lf === -1) {
      return null
    }
    start = lf + 1
  }
  return start
}

/** Cuts `line` after the `=>` that directly follows its parameters, so an arrow's body stays out. */
function cutAfterArrow(line: string, parametersEnd: number): string {
  const arrow = line.slice(parametersEnd).match(/^\s*=>/)
  return arrow ? line.slice(0, parametersEnd + arrow[0].length) : line
}

type SignatureLine = {
  text: string
  isFirst: boolean
  hasOpenGeneric: boolean
  closedGeneric: boolean
  /** Where the next line starts in the source. */
  nextLineStart: number
}

function continuesOnNextLine(
  line: SignatureLine,
  sourceText: string,
  family: LanguageFamilyId
): boolean {
  const { text, isFirst, closedGeneric, nextLineStart } = line
  return (
    text.endsWith('(') ||
    text.endsWith(',') ||
    text.endsWith('=') ||
    text.endsWith('|') ||
    (closedGeneric && text.endsWith('&')) ||
    ((closedGeneric || isFirst) &&
      hasFollowingHeaderClause(text, !closedGeneric, sourceText, nextLineStart, family))
  )
}

/** Whether the declaration's header ends with `line`, the last of `signatureLines`. */
function endsDeclarationHeader(
  line: SignatureLine,
  signatureLines: readonly string[],
  sourceText: string,
  family: LanguageFamilyId
): boolean {
  const { text, isFirst, hasOpenGeneric, closedGeneric } = line
  const continues = continuesOnNextLine(line, sourceText, family)
  if (hasOpenGeneric || countOpenParens(signatureLines.join('\n'), family) !== 0) {
    return false
  }
  return (
    stripNonCode(text, family).trimEnd().endsWith('{') ||
    text.endsWith(';') ||
    text.endsWith(':') ||
    text.endsWith('=>') ||
    (!!HEADER_CLAUSE[family]?.test(text) &&
      HEADER_END.test(stripNonCode(text, family).trimEnd())) ||
    ((isFirst || closedGeneric) && !continues)
  )
}

/** Extracts a concise, bounded declaration signature + preceding doc comment at `line` (1-based). */
export function extractDeclarationSnippet(
  sourceText: string,
  line: number,
  family: LanguageFamilyId = 'ecmascript'
): { signature: string; docComment: string | null } | null {
  const declarationStart = lineStartOffset(sourceText, line)
  if (declarationStart === null) {
    return null
  }

  // Collect declaration signature lines up to the body opening (`{`, `=>`, or balanced `)`).
  const sigLines: string[] = []
  let totalChars = 0
  const { genericListEnd: genericListLength, parameterListEnd: parameterListLength } =
    findSignatureHeaderBounds(
      sourceText.slice(declarationStart, declarationStart + MAX_PARAMETER_LIST_CHARS),
      family
    )
  const genericListEnd = genericListLength > 0 ? declarationStart + genericListLength : 0
  const parameterListEnd = parameterListLength > 0 ? declarationStart + parameterListLength : 0

  let pos = declarationStart
  for (let i = 0; i < MAX_PARAMETER_LIST_LINES && pos <= sourceText.length; i += 1) {
    const isInParameterList = pos < parameterListEnd
    if (i >= MAX_SIGNATURE_LINES && !isInParameterList) {
      break
    }
    const lineStart = pos
    const lf = sourceText.indexOf('\n', pos)
    const end = lf === -1 ? sourceText.length : lf
    let trimmed = sourceText.slice(pos, end).trimEnd()
    if (
      family === 'ecmascript' &&
      pos < genericListEnd &&
      genericListEnd < end &&
      genericListEnd === parameterListEnd
    ) {
      trimmed = cutAfterArrow(trimmed, genericListEnd - pos)
    }
    pos = end + 1
    if (i > 0 && lineStart >= genericListEnd && trimmed.trim() === '') {
      break
    }
    const maxChars = isInParameterList ? MAX_PARAMETER_LIST_CHARS : MAX_SIGNATURE_CHARS
    const remaining = maxChars - totalChars
    if (remaining <= 0) {
      break
    }
    const bounded = ellipsizeCodeUnits(trimmed, remaining)
    sigLines.push(bounded)
    totalChars += bounded.length

    const hasOpenGeneric = end < genericListEnd
    const closesHeader = endsDeclarationHeader(
      {
        text: bounded,
        isFirst: i === 0,
        hasOpenGeneric,
        closedGeneric: genericListEnd > 0 && lineStart < genericListEnd && !hasOpenGeneric,
        nextLineStart: pos
      },
      sigLines,
      sourceText,
      family
    )
    if (closesHeader || totalChars >= maxChars) {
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

  const docComment =
    (family === 'python' ? extractPythonDocstring(sourceText, declarationStart) : null) ??
    extractPrecedingDocComment(
      sourceText,
      declarationStart,
      HASH_COMMENT_FAMILIES.has(family),
      family
    )
  return { signature: dedentedSig, docComment }
}

function isCSharpGenericMethodHeader(code: string): boolean {
  if (!code.endsWith(')')) {
    return false
  }
  let depth = 0
  let open = -1
  for (let i = code.length - 1; i >= 0; i -= 1) {
    if (code[i] === ')') {
      depth += 1
    } else if (code[i] === '(') {
      depth -= 1
      if (depth === 0) {
        open = i
        break
      }
    }
  }
  if (open <= 0) {
    return false
  }
  const beforeParams = code.slice(0, open).trim()
  return (
    beforeParams.endsWith('>') &&
    !CSHARP_NON_DECLARATION.test(beforeParams) &&
    !/[=;"'{}]/.test(beforeParams) &&
    CSHARP_GENERIC_METHOD_NAME.test(beforeParams)
  )
}

function hasFollowingHeaderClause(
  line: string,
  checkSingleLineHeader: boolean,
  sourceText: string,
  nextPos: number,
  family: LanguageFamilyId
): boolean {
  const clause = HEADER_CLAUSE[family]
  if (!clause || nextPos >= sourceText.length) {
    return false
  }
  const code = stripNonCode(line, family).trimEnd().replace(LEADING_ATTRIBUTES, '')
  if (HEADER_END.test(code) || code.lastIndexOf('{') > code.lastIndexOf('}')) {
    return false
  }
  if (
    checkSingleLineHeader &&
    !SINGLE_LINE_CLAUSE_HEADER[family]?.test(code) &&
    !(family === 'csharp' && isCSharpGenericMethodHeader(code))
  ) {
    return false
  }
  const withNextLine = `${line}\n${sourceText.slice(nextPos, nextPos + 64)}`
  return clause.test(blankNonCode(withNextLine, family).slice(line.length + 1))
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
    signature: primary.javaEnumOwner
      ? ellipsizeCodeUnits(`${primary.javaEnumOwner}.${request.symbolName}`, MAX_SIGNATURE_CHARS)
      : snippet.signature,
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
