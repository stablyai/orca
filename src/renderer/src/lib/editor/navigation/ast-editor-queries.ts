import type { Node } from '@vscode/tree-sitter-wasm'
import type { TreeSitterGrammarId } from './language-grammar-registry'
import {
  collectIdentifierOccurrencesInTree,
  isReferenceIdentifierNode,
  unwrapIdentifierToken
} from './tree-sitter-document-queries'
import { nodeToSite, withParsedTree, type SymbolDefinitionSite } from './tree-sitter-runtime'

export type DocumentHighlightSite = SymbolDefinitionSite & {
  /** True when the occurrence is a declaration site (`Write` highlight), false for reads/usages. */
  isDeclaration: boolean
}

export type LinkedTagRanges = {
  open: SymbolDefinitionSite
  close: SymbolDefinitionSite
}

const WRITE_FIELD_BY_PARENT_TYPE = new Map<string, string>([
  ['assignment', 'left'],
  ['assignment_expression', 'left'],
  ['assignment_pattern', 'left'],
  ['augmented_assignment', 'left'],
  ['variable_assignment', 'name'],
  ['variable_declarator', 'name'],
  ['default_parameter', 'name'],
  ['typed_default_parameter', 'name'],
  ['arrow_function', 'parameter'],
  ['required_parameter', 'pattern'],
  ['optional_parameter', 'pattern']
])

const GO_LEFT_EXPRESSION_LIST_OWNER_TYPES = new Set([
  'short_var_declaration',
  'assignment_statement',
  'range_clause'
])

function isLocalHighlightWriteNode(node: Node): boolean {
  const parent = node.parent
  if (!parent) {
    return false
  }
  const pType = parent.type
  if (
    pType === 'variable_name' ||
    pType === 'rest_pattern' ||
    pType === 'list_splat_pattern' ||
    pType === 'dictionary_splat_pattern'
  ) {
    return isLocalHighlightWriteNode(parent)
  }
  if (pType === 'expression_list') {
    const owner = parent.parent
    return (
      !!owner &&
      GO_LEFT_EXPRESSION_LIST_OWNER_TYPES.has(owner.type) &&
      owner.childForFieldName('left')?.id === parent.id
    )
  }
  const writeField = WRITE_FIELD_BY_PARENT_TYPE.get(pType)
  if (writeField) {
    return parent.childForFieldName(writeField)?.id === node.id
  }
  if (pType === 'parameter_declaration' || pType === 'variadic_parameter_declaration') {
    return parent.childrenForFieldName('name').some((child) => child?.id === node.id)
  }
  return (
    pType === 'parameters' ||
    pType === 'formal_parameters' ||
    pType === 'typed_parameter' ||
    pType === 'simple_parameter'
  )
}

/**
 * Collects all AST-verified identifier occurrences of `symbolName` in a single parse (position-independent, cache-safe).
 * Returns `null` only when tree-sitter skips the document (minified/oversized/error); returns `[]` when parsed cleanly with 0 code occurrences.
 */
export async function collectDocumentHighlightsForSymbol(
  grammarId: TreeSitterGrammarId,
  sourceText: string,
  symbolName: string
): Promise<DocumentHighlightSite[] | null> {
  if (!symbolName || !sourceText.includes(symbolName)) {
    return []
  }
  return withParsedTree<DocumentHighlightSite[] | null>(
    grammarId,
    sourceText,
    (tree, grammar) => {
      const occurrences = collectIdentifierOccurrencesInTree(
        tree.rootNode,
        grammarId,
        sourceText,
        symbolName
      )
      if (occurrences.length === 0) {
        return []
      }
      const declKeys = new Set<string>()
      const bareName =
        grammarId === 'php' && symbolName.startsWith('$') ? symbolName.slice(1) : symbolName
      // Not `captures()`: it is quadratic when many matches share a node, as in a large `module.exports = {...}`.
      for (const capture of grammar.query
        .matches(tree.rootNode)
        .flatMap((match) => match.captures)) {
        if (
          capture.name === 'name' &&
          (capture.node.text === symbolName || capture.node.text === bareName)
        ) {
          const site = nodeToSite(capture.node)
          declKeys.add(`${site.line}:${site.column}`)
          if (grammarId === 'php' && symbolName.startsWith('$') && site.column > 1) {
            declKeys.add(`${site.line}:${site.column - 1}`)
          }
        }
      }
      return occurrences.map((site) => {
        if (declKeys.has(`${site.line}:${site.column}`)) {
          return { ...site, isDeclaration: true }
        }
        const probeCol =
          grammarId === 'php' && symbolName.startsWith('$') ? site.column : site.column - 1
        const node = unwrapIdentifierToken(
          tree.rootNode.descendantForPosition({ row: site.line - 1, column: probeCol })
        )
        return {
          ...site,
          isDeclaration: Boolean(node && isLocalHighlightWriteNode(node))
        }
      })
    },
    null
  )
}

/** Resolves the active occurrence at `(lineNumber, column)` when a file hits the 200-occurrence highlight cap. */
export async function findDocumentHighlightAtPosition(
  grammarId: TreeSitterGrammarId,
  sourceText: string,
  lineNumber: number,
  column: number
): Promise<DocumentHighlightSite | null> {
  if (lineNumber < 1 || column < 1) {
    return null
  }
  return withParsedTree<DocumentHighlightSite | null>(
    grammarId,
    sourceText,
    (tree) => {
      const row = lineNumber - 1
      const col = column - 1
      const probes = col > 0 ? [col, col - 1] : [col]
      for (const probeCol of probes) {
        const node = unwrapIdentifierToken(
          tree.rootNode.descendantForPosition({ row, column: probeCol })
        )
        if (node && isReferenceIdentifierNode(node)) {
          return { ...nodeToSite(node), isDeclaration: isLocalHighlightWriteNode(node) }
        }
      }
      return null
    },
    null
  )
}

/**
 * Finds all AST-verified identifier occurrences of `symbolName` at 1-based `(lineNumber, column)`.
 * Returns `[]` when the cursor itself is inside a comment, string, or keyword.
 */
export async function findDocumentHighlightsInText(
  grammarId: TreeSitterGrammarId,
  sourceText: string,
  lineNumber: number,
  column: number,
  symbolName: string
): Promise<DocumentHighlightSite[]> {
  if (!symbolName || lineNumber < 1 || column < 1 || !sourceText.includes(symbolName)) {
    return []
  }
  const all = await collectDocumentHighlightsForSymbol(grammarId, sourceText, symbolName)
  if (!all || all.length === 0) {
    return []
  }
  const cursorInHit = all.some(
    (s) =>
      lineNumber >= s.line && lineNumber <= s.endLine && column >= s.column && column <= s.endColumn
  )
  if (cursorInHit) {
    return all
  }
  const activeSite = await findDocumentHighlightAtPosition(
    grammarId,
    sourceText,
    lineNumber,
    column
  )
  return activeSite ? [...all, activeSite] : []
}

/**
 * Fast O(tag length) prefilter on the active line so cursor moves outside `<Tag` / `</Tag` skip WASM parsing.
 */
export function isCursorLikelyInJsxTagName(lineText: string, column: number): boolean {
  let idx = Math.min(column - 1, lineText.length)
  while (idx > 0 && /[\p{L}\p{N}_$.:-]/u.test(lineText[idx - 1])) {
    idx -= 1
  }
  while (idx > 0 && (lineText[idx - 1] === ' ' || lineText[idx - 1] === '\t')) {
    idx -= 1
  }
  if (idx > 0 && lineText[idx - 1] === '/') {
    idx -= 1
  }
  return idx > 0 && lineText[idx - 1] === '<'
}

/**
 * Finds the matching opening/closing JSX tag name ranges when the cursor is inside a JSX tag name.
 * Uses tree-sitter's TSX/JS AST so TS generics (`Array<T>`), comparisons (`a < b`), self-closing tags,
 * fragments, comments, and strings are never matched, and nested same-name tags pair accurately.
 */
export async function findLinkedJsxTagRangesInText(
  grammarId: 'tsx' | 'javascript',
  sourceText: string,
  lineNumber: number,
  column: number
): Promise<LinkedTagRanges | null> {
  if (lineNumber < 1 || column < 1 || !sourceText.includes('<')) {
    return null
  }
  return withParsedTree(
    grammarId,
    sourceText,
    (tree) => {
      const row = lineNumber - 1
      const col = column - 1
      const probePoints =
        col > 0
          ? [
              { row, column: col },
              { row, column: col - 1 }
            ]
          : [{ row, column: col }]
      for (const point of probePoints) {
        const startNode = tree.rootNode.descendantForPosition(point)
        if (!startNode) {
          continue
        }
        const pair = findEnclosingLinkedJsxPair(startNode, row, col)
        if (pair) {
          return pair
        }
      }
      return null
    },
    null
  )
}

function isCursorInsideOrAtEndOfNode(node: Node, row: number, col: number): boolean {
  const start = node.startPosition
  const end = node.endPosition
  if (row < start.row || row > end.row) {
    return false
  }
  if (row === start.row && col < start.column) {
    return false
  }
  if (row === end.row && col > end.column) {
    return false
  }
  return true
}

function findEnclosingLinkedJsxPair(node: Node, row: number, col: number): LinkedTagRanges | null {
  let cursor: Node | null = node
  while (cursor) {
    if (cursor.type === 'jsx_opening_element' || cursor.type === 'jsx_closing_element') {
      const nameNode = cursor.childForFieldName('name')
      if (!nameNode || !isCursorInsideOrAtEndOfNode(nameNode, row, col)) {
        return null
      }
      const jsxElement = cursor.parent
      if (!jsxElement || jsxElement.type !== 'jsx_element') {
        return null
      }
      const openTag = jsxElement.childForFieldName('open_tag')
      const closeTag = jsxElement.childForFieldName('close_tag')
      const openName = openTag?.childForFieldName('name')
      const closeName = closeTag?.childForFieldName('name')
      if (!openName || !closeName || !openName.text || openName.text !== closeName.text) {
        return null
      }
      return {
        open: nodeToSite(openName),
        close: nodeToSite(closeName)
      }
    }
    cursor = cursor.parent
  }
  return null
}
