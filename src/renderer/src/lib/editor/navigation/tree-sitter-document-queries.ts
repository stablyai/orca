import type { Node } from '@vscode/tree-sitter-wasm'
import type { TreeSitterGrammarId } from './language-grammar-registry'
import {
  isCommonJsExportName,
  isOverloadSignature,
  nodeToSite,
  withParsedTree,
  type SymbolDefinitionSite
} from './tree-sitter-runtime'
import {
  classifyDocumentSymbolKind,
  isClassFieldDeclarator,
  isContainerMemberDeclarator,
  isCppLocalDeclarator,
  isEnumMember,
  isEnumVariantField,
  resolveDeclarationNode
} from './tree-sitter-document-symbol-kinds'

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

type DocumentSymbolItem = SymbolDefinitionSite & {
  name: string
  kind: DocumentSymbolKindName
  /** Listed in Go to Symbol, never a definition target by name alone: `@outline_name` captures and CommonJS exports. */
  outlineOnly: boolean
  /** Full enclosing declaration range (1-based). */
  rangeStartLine: number
  rangeStartColumn: number
  rangeEndLine: number
  rangeEndColumn: number
}

const MAX_DOCUMENT_SYMBOLS = 6_000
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
      // Container members, CommonJS exports, C++ file-scope variables and Bash top-level assignments only fill capacity left by other declarations so they never displace functions or methods.
      const secondary: DocumentSymbolItem[] = []
      // Enum members fill only what is left after fields.
      const enumMembers: DocumentSymbolItem[] = []
      // Fields of Rust enum variants come last so they never displace the variants.
      const enumVariantFields: DocumentSymbolItem[] = []
      // Not `captures()`: it is quadratic when many matches share a node, as in a large `module.exports = {...}`.
      for (const capture of grammar.query
        .matches(tree.rootNode)
        .flatMap((match) => match.captures)) {
        if (capture.name !== 'name' && capture.name !== 'outline_name') {
          continue
        }
        const declNode = resolveDeclarationNode(capture.node)
        if (isCppLocalDeclarator(capture.node, declNode)) {
          continue
        }
        // Ruby `attr_accessor :name` captures a `:name` symbol; list the attribute without the colon.
        const isRubySymbol = capture.node.type === 'simple_symbol'
        let name = isRubySymbol ? capture.node.text.slice(1) : capture.node.text
        if (declNode.type === 'destructor_declaration') {
          name = `~${name}`
        } else if (
          declNode.type === 'operator_declaration' ||
          declNode.type === 'conversion_operator_declaration'
        ) {
          name = formatCSharpOperatorName(declNode, name)
        }
        if (!name) {
          continue
        }
        const isField = isClassFieldDeclarator(declNode)
        const isCommonJsExport = isCommonJsExportName(capture.node)
        const overflow = isEnumMember(declNode)
          ? enumMembers
          : isEnumVariantField(declNode)
            ? enumVariantFields
            : isCommonJsExport ||
                isContainerMemberDeclarator(declNode) ||
                declNode.type === 'variable_assignment' ||
                declNode.type === 'declaration'
              ? secondary
              : null
        if (
          overflow
            ? overflow.length >= MAX_DOCUMENT_SYMBOLS || isOverloadSignature(declNode)
            : !shouldIncludeDocumentSymbol(declNode)
        ) {
          continue
        }
        const site = nodeToSite(capture.node)
        if (isRubySymbol) {
          site.column += 1
        }
        const key = `${site.line}:${site.column}:${name}`
        if (seen.has(key)) {
          continue
        }
        seen.add(key)
        const item: DocumentSymbolItem = {
          name,
          kind: isField ? 'property' : classifyDocumentSymbolKind(declNode),
          outlineOnly: capture.name === 'outline_name' || isCommonJsExport,
          ...site,
          rangeStartLine: declNode.startPosition.row + 1,
          rangeStartColumn: declNode.startPosition.column + 1,
          rangeEndLine: declNode.endPosition.row + 1,
          rangeEndColumn: declNode.endPosition.column + 1
        }
        if (overflow) {
          overflow.push(item)
          continue
        }
        items.push(item)
        if (items.length >= MAX_DOCUMENT_SYMBOLS) {
          break
        }
      }
      return [...items, ...secondary, ...enumMembers, ...enumVariantFields]
        .slice(0, MAX_DOCUMENT_SYMBOLS)
        .sort((a, b) => a.line - b.line || a.column - b.column)
    },
    []
  )
}

/** C# operator captures are the bare operator token (`+`) or a conversion's target type; spell the keyword so the outline matches the declaration. */
function formatCSharpOperatorName(declNode: Node, rawName: string): string {
  if (declNode.type === 'operator_declaration') {
    return `operator ${rawName}`
  }
  const keyword = declNode.children.find(
    (child) => child?.text === 'implicit' || child?.text === 'explicit'
  )?.text
  return keyword ? `${keyword} operator ${rawName}` : `operator ${rawName}`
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
      // `save` and `save!` are two Ruby methods.
      if (grammarId === 'ruby' && node.text !== symbolName) {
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

/** Excludes function-local `const`/`let` bindings and non-ambient overload signatures from `Cmd+Shift+O` outline while keeping module-level & function bindings. */
function shouldIncludeDocumentSymbol(decl: Node): boolean {
  if (decl.type !== 'variable_declarator') {
    return !isOverloadSignature(decl)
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
    scopeParent.type === 'ambient_declaration' ||
    (scopeParent.type === 'statement_block' &&
      (scopeParent.parent?.type === 'internal_module' ||
        scopeParent.parent?.type === 'module' ||
        scopeParent.parent?.type === 'ambient_declaration'))
  )
}
