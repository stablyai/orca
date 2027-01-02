import type { Node, Tree } from '@vscode/tree-sitter-wasm'
import { isRelativeSpecifier } from './import-candidate-paths'
import type { TreeSitterGrammarId } from './language-grammar-registry'
import {
  findNameBindings,
  findNameNodeAtCursor,
  findScope,
  isInScope,
  pickInnermostBindings,
  replacesRequire
} from './lexical-name-scope'

/** The `store` of `store.open`, when an import may bind it to a whole module. */
export type ModuleQualifier =
  | { requireSpecifier: string }
  | {
      name: string
      /** The imports that bind `name`, as written. */
      importStatementsText: string
      /** What `import * as name` reads from; null in Python, where only the file system tells a module from a value. */
      namespaceSpecifier: string | null
    }

const MEMBER_ACCESS_TYPE = /^(?:member_expression|nested_type_identifier|attribute)$/

/** Finds the imported module that qualifies the symbol at the 1-based cursor. */
export function findModuleQualifier(
  tree: Tree,
  grammarId: TreeSitterGrammarId,
  sourceText: string,
  importNodes: Node[],
  symbolName: string,
  lineNumber: number,
  column: number
): ModuleQualifier | null {
  if (importNodes.length === 0 && (grammarId !== 'javascript' || !sourceText.includes('require'))) {
    return null
  }
  const symbol = findNameNodeAtCursor(tree, symbolName, lineNumber, column)
  const access = symbol?.parent
  const qualifier = access && MEMBER_ACCESS_TYPE.test(access.type) ? access.firstNamedChild : null
  if (!symbol || qualifier?.type !== 'identifier' || access?.lastNamedChild?.id !== symbol.id) {
    return null
  }
  if (importNodes.length === 0) {
    return findRequiredModule(qualifier, sourceText)
  }
  const name = qualifier.text
  const isPython = grammarId === 'python'
  const visibleImports = importNodes.filter((statement) => {
    const scope = findScope(statement)
    return (
      scope !== null &&
      isInScope(scope, qualifier) &&
      (isPython ? bindsPythonName(statement, name) : findNamespaceName(statement) === name)
    )
  })
  // An import inside a function hides the module's own; scopes that hold the cursor are nested.
  const scopeStarts = visibleImports.map((statement) => findScope(statement)?.startIndex ?? 0)
  const innermostStart = Math.max(...scopeStarts)
  const imports = visibleImports.filter((_, index) => scopeStarts[index] === innermostStart)
  const namespaceSpecifier = isPython
    ? null
    : (imports[0]?.childForFieldName('source')?.text.slice(1, -1) ?? null)
  const importScope = imports[0] ? findScope(imports[0]) : null
  // A local variable or parameter that shares the module's name hides it, unless the import sits further in.
  return importScope &&
    (isPython || namespaceSpecifier) &&
    !findNameBindings(sourceText, name, qualifier).some(({ node }) => isInScope(importScope, node))
    ? {
        name,
        importStatementsText: imports.map((statement) => statement.text).join('\n'),
        namespaceSpecifier
      }
    : null
}

function findNamespaceName(statement: Node): string | undefined {
  return statement.descendantsOfType('namespace_import')[0]?.firstNamedChild?.text
}

/** `import a.b` binds `a`, and `import a.b as c` binds `c`. */
function bindsPythonName(statement: Node, name: string): boolean {
  return statement
    .childrenForFieldName('name')
    .some((bound) => (bound?.childForFieldName('alias') ?? bound?.firstChild)?.text === name)
}

function findRequiredModule(qualifier: Node, sourceText: string): ModuleQualifier | null {
  if (qualifier.tree.rootNode.hasError) {
    return null
  }
  const bindings = pickInnermostBindings(
    findNameBindings(sourceText, qualifier.text, qualifier),
    qualifier
  )
  const declaration = bindings.length === 1 ? bindings[0].node.parent : null
  if (
    declaration?.type !== 'variable_declarator' ||
    declaration.parent?.childForFieldName('kind')?.text !== 'const'
  ) {
    return null
  }
  const call = declaration.childForFieldName('value')
  const callee = call?.childForFieldName('function')
  if (call?.type !== 'call_expression' || callee?.text !== 'require') {
    return null
  }
  const args = call.childForFieldName('arguments')?.namedChildren.filter((node) => !node?.isExtra)
  const path = args?.length === 1 ? args[0] : null
  if (path?.type !== 'string') {
    return null
  }
  const requireSpecifier = path.text.slice(1, -1)
  return requireSpecifier.length <= 512 &&
    !requireSpecifier.includes('\\') &&
    isRelativeSpecifier(requireSpecifier) &&
    findNameBindings(sourceText, 'require', callee).length === 0 &&
    !replacesRequire(sourceText, callee)
    ? { requireSpecifier }
    : null
}
