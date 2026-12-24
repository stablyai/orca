import type { Node } from '@vscode/tree-sitter-wasm'
import type { TreeSitterGrammarId } from './language-grammar-registry'
import type {
  DefinitionSearchHost,
  ResolveDefinitionRequest,
  SymbolDefinitionTarget
} from './symbol-definition-resolver'
import {
  collectSymbolCaptures,
  nodeToSite,
  withParsedTree,
  type SymbolDefinitionSite
} from './tree-sitter-runtime'

type SameFileDefinitionSite = SymbolDefinitionSite & {
  outOfScope?: boolean
}

type SameFileDefinitionScan = {
  sites: SameFileDefinitionSite[]
  importStatementsText: string | null
}

export type SameFileDefinitions = {
  targets: SymbolDefinitionTarget[]
  ownDeclTargets: SymbolDefinitionTarget[]
  /** Definitions local to a function that does not contain the cursor. */
  outOfScopeTargets: SymbolDefinitionTarget[]
  /** Real import / `export ... from` / macro statements that mention the symbol, plus every Rust `mod x;`, joined in document order.
   * Null when the grammar has no import captures or the tree has syntax errors. */
  importStatementsText: string | null
}

const ECMASCRIPT_FUNCTION_SCOPES: ReadonlySet<string> = new Set([
  'function_declaration',
  'generator_function_declaration',
  'function_expression',
  'generator_function',
  'arrow_function',
  'method_definition'
])
// Function-like nodes whose nested definitions are local to that function body.
const FUNCTION_SCOPE_TYPES: Partial<Record<TreeSitterGrammarId, ReadonlySet<string>>> = {
  typescript: ECMASCRIPT_FUNCTION_SCOPES,
  tsx: ECMASCRIPT_FUNCTION_SCOPES,
  javascript: ECMASCRIPT_FUNCTION_SCOPES,
  python: new Set(['function_definition'])
}

/** Splits the current file's same-name definitions by cursor and lexical visibility, reading real imports from the same parse. */
export async function lookupSameFileDefinitions(
  request: ResolveDefinitionRequest,
  grammarId: TreeSitterGrammarId,
  findDefinitions: DefinitionSearchHost['findDefinitions'],
  scanFile: typeof scanSameFileDefinitions
): Promise<SameFileDefinitions> {
  const { lineNumber, column, sourceText, symbolName } = request
  const scan: SameFileDefinitionScan = findDefinitions
    ? {
        sites: await findDefinitions(grammarId, sourceText, symbolName),
        importStatementsText: null
      }
    : await scanFile(grammarId, sourceText, symbolName, lineNumber, column)
  // `obj.pay()` / `obj?.pay()` names a member, so same-file methods stay ahead of a same-named import.
  const isMemberAccess = isMemberAccessAtCursor(request.lineText, column, symbolName)
  const targets: SymbolDefinitionTarget[] = []
  const ownDeclTargets: SymbolDefinitionTarget[] = []
  const outOfScopeTargets: SymbolDefinitionTarget[] = []
  for (const { outOfScope, ...site } of scan.sites) {
    const target = { filePath: request.filePath, relativePath: request.relativePath, ...site }
    if (isCursorInsideSite(lineNumber, column, site)) {
      ownDeclTargets.push(target)
    } else if (outOfScope && !isMemberAccess) {
      outOfScopeTargets.push(target)
    } else {
      targets.push(target)
    }
  }
  return {
    targets,
    ownDeclTargets,
    outOfScopeTargets,
    importStatementsText: scan.importStatementsText
  }
}

export async function scanSameFileDefinitions(
  grammarId: TreeSitterGrammarId,
  sourceText: string,
  symbolName: string,
  lineNumber: number,
  column: number,
  { moduleScopeOnly = false }: { moduleScopeOnly?: boolean } = {}
): Promise<SameFileDefinitionScan> {
  const unavailable: SameFileDefinitionScan = { sites: [], importStatementsText: null }
  if (!symbolName || !sourceText.includes(symbolName)) {
    return unavailable
  }
  const scopeTypes = FUNCTION_SCOPE_TYPES[grammarId]
  return withParsedTree(
    grammarId,
    sourceText,
    (tree, grammar) => {
      const captures = collectSymbolCaptures(tree, grammar, symbolName)
      if (!captures) {
        return unavailable
      }
      const { importNodes } = captures
      const definitionNodes = captures.definitionNodes.filter(
        (node) => !moduleScopeOnly || !(node.parent && isInsidePythonLocalScope(node.parent))
      )
      const sites = definitionNodes.map((node): SameFileDefinitionSite => {
        const site = nodeToSite(node)
        return scopeTypes && isLocalToFunctionOutside(node, scopeTypes, lineNumber, column)
          ? { ...site, outOfScope: true }
          : site
      })
      if (!grammar.query.captureNames.includes('import') || tree.rootNode.hasError) {
        return { sites, importStatementsText: null }
      }
      const importStatementsText = importNodes
        .filter((node) => !moduleScopeOnly || !isInsidePythonLocalScope(node))
        // A Rust `mod net;` proves that `use net::Conn;` is local, so it stays for every symbol.
        .filter((node) => node.type === 'mod_item' || node.text.includes(symbolName))
        .map((node) => node.text)
        .join('\n')
      return { sites, importStatementsText }
    },
    unavailable
  )
}

function isInsidePythonLocalScope(statement: Node): boolean {
  for (let node = statement.parent; node; node = node.parent) {
    if (node.type === 'function_definition' || node.type === 'class_definition') {
      return true
    }
  }
  return false
}

function isLocalToFunctionOutside(
  nameNode: Node,
  scopeTypes: ReadonlySet<string>,
  lineNumber: number,
  column: number
): boolean {
  // Start above the declaring node: a function's own name binds in its enclosing scope.
  for (let node = nameNode.parent?.parent ?? null; node; node = node.parent) {
    if (scopeTypes.has(node.type)) {
      return !isCursorInsideSite(lineNumber, column, nodeToSite(node))
    }
  }
  return false
}

function isMemberAccessAtCursor(lineText: string, column: number, symbolName: string): boolean {
  const start = lineText.lastIndexOf(symbolName, column - 1)
  if (start <= 0 || start + symbolName.length < column - 1) {
    return false
  }
  // `...name` is a spread, not member access.
  return lineText[start - 1] === '.' && lineText[start - 2] !== '.'
}

function isCursorInsideSite(line: number, column: number, site: SymbolDefinitionSite): boolean {
  return !(
    line < site.line ||
    line > site.endLine ||
    (line === site.line && column < site.column) ||
    (line === site.endLine && column > site.endColumn)
  )
}
