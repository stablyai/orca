import type { Node } from '@vscode/tree-sitter-wasm'
import type { TreeSitterGrammarId } from './language-grammar-registry'
import { nodeToSite, withParsedTree, type SymbolDefinitionSite } from './tree-sitter-runtime'

export type DocumentSymbolKindName =
  | 'function'
  | 'method'
  | 'class'
  | 'interface'
  | 'enum'
  | 'struct'
  | 'type'
  | 'module'
  | 'property'
  | 'constant'
  | 'variable'

export type DocumentSymbolItem = SymbolDefinitionSite & {
  name: string
  kind: DocumentSymbolKindName
  /** Full enclosing declaration range (1-based). */
  rangeStartLine: number
  rangeStartColumn: number
  rangeEndLine: number
  rangeEndColumn: number
}

const MAX_DOCUMENT_SYMBOLS = 500
export const MAX_REFERENCES_PER_FILE = 200

const COMMENT_OR_STRING_NODE =
  /(?:^|_)(?:comment|string|string_fragment|string_content|template_string|raw_string|interpreted_string|char_literal|character_literal|text_block|heredoc|regex|encapsed_string)/i
const INTERPOLATION_NODE =
  /interpolation|template_substitution|embedded|simple_expansion|^expansion$|^variable_name$/i
const IDENTIFIER_NODE_PATTERN = /(?:^|_)(?:identifier|name|constant|word|label|self|super)$/i
const NON_SYMBOL_LITERAL_TYPES = new Set(
  'true false null undefined none nil this self super predefined_type primitive_type builtin_type'.split(
    ' '
  )
)

/** Extracts named declarations in a document for `Cmd+Shift+O` Go to Symbol in File. */
export async function findAllDefinitionsInText(
  grammarId: TreeSitterGrammarId,
  sourceText: string
): Promise<DocumentSymbolItem[]> {
  if (!sourceText.trim()) {
    return []
  }
  return withParsedTree(
    grammarId,
    sourceText,
    (tree, grammar) => {
      const seen = new Set<string>()
      const items: DocumentSymbolItem[] = []
      for (const capture of grammar.query.captures(tree.rootNode)) {
        if (capture.name !== 'name') {
          continue
        }
        const name = capture.node.text
        if (!name || !shouldIncludeDocumentSymbol(capture.node)) {
          continue
        }
        const site = nodeToSite(capture.node)
        const key = `${site.line}:${site.column}:${name}`
        if (seen.has(key)) {
          continue
        }
        seen.add(key)
        const declNode = resolveDeclarationNode(capture.node)
        items.push({
          name,
          kind: classifyDocumentSymbolKind(declNode),
          ...site,
          rangeStartLine: declNode.startPosition.row + 1,
          rangeStartColumn: declNode.startPosition.column + 1,
          rangeEndLine: declNode.endPosition.row + 1,
          rangeEndColumn: declNode.endPosition.column + 1
        })
        if (items.length >= MAX_DOCUMENT_SYMBOLS) {
          break
        }
      }
      return items
    },
    []
  )
}

/** True when the token at 1-based `(lineNumber, column)` is a real code identifier (not a keyword, comment, string, or literal). */
export async function isIdentifierAtPosition(
  grammarId: TreeSitterGrammarId,
  sourceText: string,
  lineNumber: number,
  column: number
): Promise<boolean> {
  if (lineNumber < 1 || column < 1) {
    return false
  }
  return withParsedTree(
    grammarId,
    sourceText,
    (tree) => {
      const rawNode = tree.rootNode.descendantForPosition({
        row: lineNumber - 1,
        column: column - 1
      })
      const node = unwrapIdentifierToken(rawNode)
      return Boolean(node && isReferenceIdentifierNode(node))
    },
    false
  )
}

/** Finds whole-word code identifier occurrences of `symbolName`, excluding comments, strings, and keywords. */
export async function findIdentifierOccurrencesInText(
  grammarId: TreeSitterGrammarId,
  sourceText: string,
  symbolName: string
): Promise<SymbolDefinitionSite[]> {
  if (!symbolName || !sourceText.includes(symbolName)) {
    return []
  }
  return withParsedTree(
    grammarId,
    sourceText,
    (tree) => collectIdentifierOccurrencesInTree(tree.rootNode, grammarId, sourceText, symbolName),
    []
  )
}

/** Scans an already-parsed tree-sitter root for whole-word code identifier occurrences of `symbolName`. */
export function collectIdentifierOccurrencesInTree(
  rootNode: Node,
  grammarId: TreeSitterGrammarId,
  sourceText: string,
  symbolName: string
): SymbolDefinitionSite[] {
  const escaped = symbolName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const wordPattern =
    (grammarId === 'php' || grammarId === 'bash') && !symbolName.startsWith('$')
      ? new RegExp(`(?:(?<![$\\w])|(?<=\\$))${escaped}(?![$\\w])`, 'g')
      : new RegExp(`(?<![$\\w])${escaped}(?![$\\w])`, 'g')
  const lines = sourceText.split(/\r?\n/)
  const hits: SymbolDefinitionSite[] = []
  for (let row = 0; row < lines.length; row += 1) {
    const lineText = lines[row]
    if (!lineText.includes(symbolName)) {
      continue
    }
    for (const match of lineText.matchAll(wordPattern)) {
      const col = match.index ?? 0
      const probeCol = grammarId === 'php' && symbolName.startsWith('$') ? col + 1 : col
      const node = unwrapIdentifierToken(rootNode.descendantForPosition({ row, column: probeCol }))
      if (!node || !isReferenceIdentifierNode(node)) {
        continue
      }
      hits.push({
        line: row + 1,
        column: col + 1,
        endLine: row + 1,
        endColumn: col + symbolName.length + 1
      })
      if (hits.length >= MAX_REFERENCES_PER_FILE) {
        return hits
      }
    }
  }
  return hits
}

/** Maps PHP's unnamed `$` sigil token to its parent `variable_name` node so `$foo` is treated as an identifier. */
export function unwrapIdentifierToken(node: Node | null): Node | null {
  if (node && !node.isNamed && node.type === '$' && node.parent?.type === 'variable_name') {
    return node.parent
  }
  return node
}

export function isReferenceIdentifierNode(node: Node): boolean {
  if (!node.isNamed || NON_SYMBOL_LITERAL_TYPES.has(node.type)) {
    return false
  }
  if (!IDENTIFIER_NODE_PATTERN.test(node.type)) {
    return false
  }
  return !isInsideCommentOrString(node)
}

function isInsideCommentOrString(node: Node): boolean {
  let cursor: Node | null = node
  while (cursor) {
    if (INTERPOLATION_NODE.test(cursor.type)) {
      return false
    }
    if (COMMENT_OR_STRING_NODE.test(cursor.type)) {
      return true
    }
    cursor = cursor.parent
  }
  return false
}

function resolveDeclarationNode(captureNode: Node): Node {
  let current = captureNode.parent ?? captureNode
  // Walk up from destructuring patterns (`const { a } = obj`) to the enclosing `variable_declarator`.
  while (
    current.parent &&
    (current.type === 'object_pattern' ||
      current.type === 'array_pattern' ||
      current.type === 'pair_pattern' ||
      current.type === 'assignment_pattern' ||
      current.type === 'rest_pattern')
  ) {
    current = current.parent
  }
  return current
}

/** Excludes function-local `const`/`let` bindings from `Cmd+Shift+O` outline while keeping module-level & function bindings. */
function shouldIncludeDocumentSymbol(captureNode: Node): boolean {
  const decl = resolveDeclarationNode(captureNode)
  if (decl.type !== 'variable_declarator') {
    return true
  }
  const valueType = decl.childForFieldName('value')?.type ?? ''
  if (/function|arrow|class/.test(valueType)) {
    return true
  }
  const statement = decl.parent
  const scopeParent = statement?.parent
  if (!scopeParent) {
    return true
  }
  return (
    scopeParent.type === 'program' ||
    scopeParent.type === 'export_statement' ||
    scopeParent.type === 'module' ||
    (scopeParent.type === 'statement_block' && scopeParent.parent?.type === 'internal_module')
  )
}

function classifyDocumentSymbolKind(declNode: Node): DocumentSymbolKindName {
  const parentType = declNode.type
  if (parentType === 'variable_declarator') {
    const valueType = declNode.childForFieldName('value')?.type ?? ''
    if (/function|arrow/.test(valueType)) {
      return 'function'
    }
    if (/class/.test(valueType)) {
      return 'class'
    }
    const container = declNode.parent
    if (container?.type === 'lexical_declaration' && container.firstChild?.text === 'const') {
      return 'constant'
    }
    return 'variable'
  }
  if (parentType === 'function_definition') {
    const memberContainer =
      declNode.parent?.type === 'decorated_definition' ? declNode.parent.parent : declNode.parent
    if (memberContainer?.type === 'block' && memberContainer.parent?.type === 'class_definition') {
      return 'method'
    }
  }
  if (parentType === 'type_spec') {
    let typeChild = declNode.childForFieldName('type')
    while (typeChild?.type === 'parenthesized_type') {
      typeChild = typeChild.namedChildren.find((child) => child?.type !== 'comment') ?? null
    }
    const specType = typeChild?.type
    if (specType === 'struct_type') {
      return 'struct'
    }
    if (specType === 'interface_type') {
      return 'interface'
    }
  }
  if (/interface|trait/.test(parentType)) {
    return 'interface'
  }
  if (/class/.test(parentType)) {
    return 'class'
  }
  if (/(?:^|_)struct|record/.test(parentType)) {
    return 'struct'
  }
  if (/enum/.test(parentType)) {
    return 'enum'
  }
  if (/method|constructor/.test(parentType)) {
    return 'method'
  }
  if (/function|macro/.test(parentType)) {
    return 'function'
  }
  if (/type_|alias/.test(parentType)) {
    return 'type'
  }
  if (/module|namespace|mod_/.test(parentType)) {
    return 'module'
  }
  if (/const|preproc/.test(parentType)) {
    return 'constant'
  }
  if (/field|property/.test(parentType)) {
    return 'property'
  }
  if (parentType === 'assignment' && declNode.childForFieldName('left')?.type === 'constant') {
    return 'constant'
  }
  return 'variable'
}
