import type { Node, Tree } from '@vscode/tree-sitter-wasm'
import { findCppLocalDeclaration } from './cpp-local-definition'
import { findCSharpLocalDeclaration, findCSharpLocalFunction } from './csharp-local-definition'
import {
  findGoLocalDeclaration,
  findGoPackageQualifier,
  type GoPackageQualifier
} from './go-package-qualifier'
import type { LocalSymbolImport } from './import-path-resolver'
import { findJavaLocalDeclaration, javaStaticImportOwners } from './java-local-definition'
import type { TreeSitterGrammarId } from './language-grammar-registry'
import {
  findNameBindings,
  findNameNodeAtCursor,
  findScope,
  isInScope,
  isScopedName,
  mayMeanOther,
  mayOutliveBlock,
  pickInnermostBindings
} from './lexical-name-scope'
import type {
  DefinitionSearchHost,
  ResolveDefinitionRequest,
  SymbolDefinitionTarget
} from './symbol-definition-resolver'
import { findModuleQualifier, type ModuleQualifier } from './module-qualifier'
import { findPhpParameter } from './php-parameter-definition'
import { findRustLocalDeclaration } from './rust-local-definition'
import {
  bindsPythonName,
  collectSymbolCaptures,
  isCommonJsExportName,
  isEcmascriptMember,
  nodeToSite,
  withParsedTree,
  type SymbolDefinitionSite
} from './tree-sitter-runtime'

type SameFileDefinitionSite = SymbolDefinitionSite & {
  outOfScope?: boolean
  /** A method or field that a plain name at the cursor cannot mean. */
  needsReceiver?: boolean
  isCommonJsExport?: boolean
}

type SameFileDefinitionScan = {
  sites: SameFileDefinitionSite[]
  importStatementsText: string | null
  aliasedImport?: LocalSymbolImport
  javaStaticOwners?: Set<string>
  goPackageQualifier?: GoPackageQualifier | null
  moduleQualifier?: ModuleQualifier | null
  localBinding?: SymbolDefinitionSite | null
}

export type SameFileDefinitions = {
  targets: SymbolDefinitionTarget[]
  ownDeclTargets: SymbolDefinitionTarget[]
  /** Definitions local to a function that does not contain the cursor. */
  outOfScopeTargets: SymbolDefinitionTarget[]
  /** Real import / `export ... from` / macro statements that mention the symbol, plus every Rust `mod x;`, joined in document order.
   * Null when the grammar has no import captures or the tree has syntax errors. */
  importStatementsText: string | null
  aliasedImport?: LocalSymbolImport
  javaStaticOwners?: Set<string>
  goPackageQualifier: GoPackageQualifier | null
  moduleQualifier: ModuleQualifier | null
  /** The parameter or local variable that the plain name at the cursor means, when no definition query lists it. */
  localBindingTarget: SymbolDefinitionTarget | null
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
// A name bound inside one of these is not visible to the rest of the module or package.
const NON_MODULE_SCOPE_TYPES: Partial<Record<TreeSitterGrammarId, ReadonlySet<string>>> = {
  python: new Set(['function_definition', 'class_definition']),
  go: new Set(['block'])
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
  const textBeforeSymbol = textBeforeSymbolAtCursor(request.lineText, column, symbolName)
  // `obj.pay()` / `obj?.pay()` names a member, so same-file methods stay ahead of a same-named import; `...name` is a spread.
  const isMemberAccess = /(?<!\.)\.$/.test(textBeforeSymbol)
  // An export binds no local name, and `service.save()` names another module's `save`.
  const isOwnExportAccess = /(?<![.\w$])(?:module\.)?exports\.$/.test(textBeforeSymbol)
  const targets: SymbolDefinitionTarget[] = []
  const ownDeclTargets: SymbolDefinitionTarget[] = []
  const outOfScopeTargets: SymbolDefinitionTarget[] = []
  const receiverTargets: SymbolDefinitionTarget[] = []
  for (const { outOfScope, needsReceiver, isCommonJsExport, ...site } of scan.sites) {
    const target = { filePath: request.filePath, relativePath: request.relativePath, ...site }
    if (isCursorInsideSite(lineNumber, column, site)) {
      ownDeclTargets.push(target)
    } else if (isCommonJsExport) {
      if (isOwnExportAccess) {
        targets.push(target)
      }
    } else if (needsReceiver) {
      receiverTargets.push(target)
    } else if (outOfScope && !isMemberAccess) {
      outOfScopeTargets.push(target)
    } else {
      targets.push(target)
    }
  }
  return {
    targets,
    ownDeclTargets,
    outOfScopeTargets: receiverTargets.length > 0 ? receiverTargets : outOfScopeTargets,
    importStatementsText: scan.importStatementsText,
    aliasedImport: scan.aliasedImport,
    javaStaticOwners: scan.javaStaticOwners,
    goPackageQualifier: scan.goPackageQualifier ?? null,
    moduleQualifier: scan.moduleQualifier ?? null,
    localBindingTarget: scan.localBinding
      ? { filePath: request.filePath, relativePath: request.relativePath, ...scan.localBinding }
      : null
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
  const nonModuleScopeTypes = moduleScopeOnly ? NON_MODULE_SCOPE_TYPES[grammarId] : undefined
  return withParsedTree(
    grammarId,
    sourceText,
    (tree, grammar) => {
      if (grammarId === 'php' && !moduleScopeOnly) {
        const parameter = findPhpParameter(tree, symbolName, lineNumber, column)
        if (parameter) {
          return { sites: [], importStatementsText: null, localBinding: nodeToSite(parameter) }
        }
      }
      const rustLocal =
        grammarId === 'rust' ? findRustLocalDeclaration(tree, symbolName, lineNumber, column) : null
      if (rustLocal) {
        return { sites: [], importStatementsText: null, localBinding: nodeToSite(rustLocal) }
      }
      const captures = collectSymbolCaptures(tree, grammar, symbolName, { grammarId, lineNumber })
      if (!captures) {
        return unavailable
      }
      const { importNodes } = captures
      if (!moduleScopeOnly && captures.localFunctions) {
        const user = findNameNodeAtCursor(tree, symbolName, lineNumber, column)
        const local = captures.localFunctions.length
          ? findCSharpLocalFunction(user, captures.localFunctions)
          : null
        if (local) {
          return { sites: [nodeToSite(local)], importStatementsText: null }
        }
        const variable = findCSharpLocalDeclaration(user)
        if (variable) {
          return { sites: [], importStatementsText: null, localBinding: nodeToSite(variable) }
        }
      }
      if (scopeTypes && !moduleScopeOnly) {
        const user = findNameNodeAtCursor(tree, symbolName, lineNumber, column)
        const aliasedImport = findAliasedImportSource(user)
        if (aliasedImport) {
          return { sites: [], importStatementsText: '', aliasedImport }
        }
        const localBinding = findLocalBinding(user, sourceText, symbolName, captures)
        if (localBinding) {
          return { sites: [], importStatementsText: null, localBinding: nodeToSite(localBinding) }
        }
      }
      if ((grammarId === 'go' || grammarId === 'cpp') && !moduleScopeOnly) {
        const user = findNameNodeAtCursor(tree, symbolName, lineNumber, column)
        const findLocal = grammarId === 'go' ? findGoLocalDeclaration : findCppLocalDeclaration
        const local = user && findLocal(user)
        if (local) {
          // Hover shows the line of a listed `var`, `const` or `Lock guard(mutex);`, but has none for a parameter.
          const isListed = captures.definitionNodes.some((node) => node.id === local.id)
          return isListed
            ? { sites: [nodeToSite(local)], importStatementsText: null }
            : { sites: [], importStatementsText: null, localBinding: nodeToSite(local) }
        }
      }
      const javaUser =
        grammarId === 'java' && !moduleScopeOnly
          ? findNameNodeAtCursor(tree, symbolName, lineNumber, column)
          : null
      const javaLocal = javaUser && findJavaLocalDeclaration(javaUser, symbolName)
      if (javaLocal) {
        return { sites: [], importStatementsText: null, localBinding: nodeToSite(javaLocal) }
      }
      // `app::Color c;` and `Color::Red` name a type, never the method in `app::Theme::Color() {}`.
      const isCppType =
        grammarId === 'cpp' &&
        /^(?:type|namespace)_identifier$/.test(
          findNameNodeAtCursor(tree, symbolName, lineNumber, column)?.type ?? ''
        )
      const reachableNodes = keepReachablePrivateNames(captures.definitionNodes, lineNumber, column)
      const definitionNodes = (
        scopeTypes && !moduleScopeOnly
          ? dropHiddenDefinitions(
              findNameNodeAtCursor(tree, symbolName, lineNumber, column),
              grammarId,
              sourceText,
              reachableNodes
            )
          : reachableNodes
      ).filter(
        (node) =>
          (!nonModuleScopeTypes || isModuleLevelName(node, nonModuleScopeTypes)) &&
          !(isCppType && isNestedCppFunctionName(node))
      )
      const javaStaticOwners =
        javaUser && /\bimport(?:\s+static\b|\s*\/)/.test(sourceText)
          ? javaStaticImportOwners(javaUser)
          : undefined
      const needsReceiver = scopeTypes
        ? findMembersOutOfReach(tree, sourceText, symbolName, definitionNodes, lineNumber, column)
        : null
      const sites = definitionNodes.map((node): SameFileDefinitionSite => {
        const site = nodeToSite(node)
        const outOfScope =
          scopeTypes && isLocalToFunctionOutside(node, scopeTypes, lineNumber, column)
        if (javaStaticOwners && javaUser && node.parent?.type === 'variable_declarator') {
          const members = node.parent.parent?.parent
          // Enum constant bodies also see the fields declared after the constants.
          const body = members?.type === 'enum_body_declarations' ? members.parent : members
          if (
            body &&
            (javaUser.startIndex < body.startIndex || javaUser.endIndex > body.endIndex)
          ) {
            return { ...site, needsReceiver: true }
          }
        }
        if (!outOfScope && needsReceiver?.has(node.id)) {
          return { ...site, needsReceiver: true }
        }
        if (isCommonJsExportName(node)) {
          return { ...site, isCommonJsExport: true }
        }
        return outOfScope ? { ...site, outOfScope: true } : site
      })
      const goPackageQualifier =
        grammarId === 'go' ? findGoPackageQualifier(tree, symbolName, lineNumber, column) : null
      // Only TypeScript, JavaScript and Python have function scopes here.
      const moduleQualifier =
        !moduleScopeOnly && scopeTypes
          ? findModuleQualifier(
              tree,
              grammarId,
              sourceText,
              importNodes,
              symbolName,
              lineNumber,
              column
            )
          : null
      if (!grammar.query.captureNames.includes('import') || tree.rootNode.hasError) {
        return {
          sites,
          importStatementsText: null,
          goPackageQualifier,
          moduleQualifier,
          javaStaticOwners
        }
      }
      const importStatementsText = importNodes
        .filter((node) => !nonModuleScopeTypes || !isInsideScope(node, nonModuleScopeTypes))
        // A Rust `mod net;` proves that `use net::Conn;` is local, so it stays for every symbol.
        .filter((node) => node.type === 'mod_item' || node.text.includes(symbolName))
        .map((node) => node.text)
        .join('\n')
      return { sites, importStatementsText, goPackageQualifier, moduleQualifier }
    },
    unavailable
  )
}

// In `import { parse as parseDate }`, `parse` names the export, even if another import binds it locally.
function findAliasedImportSource(user: Node | null): LocalSymbolImport | null {
  const item = user?.parent
  if (
    !user ||
    item?.type !== 'import_specifier' ||
    !item.childForFieldName('alias') ||
    !item.childForFieldName('name')?.equals(user)
  ) {
    return null
  }
  const statement = item.parent?.parent?.parent
  const source = statement?.childForFieldName('source')
  if (!source || statement?.hasError) {
    return null
  }
  const length = source.endIndex - source.startIndex - 2
  if (length < 1 || length > 512) {
    return null
  }
  return {
    specifier: source.text.slice(1, -1),
    importedName: user.text,
    isDefault: user.text === 'default'
  }
}

/** The first parameter, loop variable or other name in the nearest scope that binds the plain name at the cursor.
 * Null when that scope has a definition the queries list, or an import of the name. */
function findLocalBinding(
  user: Node | null,
  sourceText: string,
  symbolName: string,
  { definitionNodes, importNodes }: { definitionNodes: Node[]; importNodes: Node[] }
): Node | null {
  if (!user || !isPlainName(user) || isTagOrTypeQualifier(user)) {
    return null
  }
  const bindings = pickInnermostBindings(findNameBindings(sourceText, symbolName, user), user)
  const definitionIds = new Set(definitionNodes.map((node) => node.id))
  if (bindings.length === 0 || bindings.some(({ node }) => definitionIds.has(node.id))) {
    return null
  }
  // Python can import inside the function, or set `load = None` where `from fast import load` fails.
  const isImported = importNodes.some((statement) => {
    const scope = bindsPythonName(statement, symbolName) ? findScope(statement) : null
    return scope !== null && isInScope(scope, user) && isInScope(bindings[0].scope, scope)
  })
  // In `function opts(opts) {}` the parameter hides the expression's own name.
  const isExpressionName = ({ node }: { node: Node }) =>
    /^(?:function_expression|generator_function)$/.test(node.parent?.type ?? '')
  const binding =
    bindings.find((found) => isExpressionName(found) && found.node.id === user.id) ??
    bindings.find((found) => !isExpressionName(found)) ??
    bindings[0]
  return isImported ? null : binding.node
}

/** Leaves out the same-named definitions that the variable at the cursor cannot mean: in another block, behind a nearer
 * one, or a member. Keeps them all when the one it means is not listed or not certain. */
function dropHiddenDefinitions(
  user: Node | null,
  grammarId: TreeSitterGrammarId,
  sourceText: string,
  definitionNodes: Node[]
): Node[] {
  // After a syntax error the blocks may be read wrong.
  if (!user || definitionNodes.length < 2 || user.tree.rootNode.hasError) {
    return definitionNodes
  }
  // `const { name } = this` declares a variable and reads the member, so only that click keeps members.
  const readsMember = user.type === 'shorthand_property_identifier_pattern'
  if (!(readsMember || isPlainName(user)) || isTagOrTypeQualifier(user)) {
    return definitionNodes
  }
  const bindings = pickInnermostBindings(findNameBindings(sourceText, user.text, user), user)
  const visible = new Set(bindings.map(({ node }) => node.id))
  const isUncertain =
    !definitionNodes.some((node) => visible.has(node.id)) ||
    mayMeanOther(sourceText, bindings, user) ||
    (grammarId === 'javascript' &&
      definitionNodes.some(
        (node) => !visible.has(node.id) && mayOutliveBlock(node, bindings[0].scope, user)
      ))
  if (isUncertain) {
    return definitionNodes
  }
  const isMember = isMemberHiddenFrom(user)
  return definitionNodes.filter(
    (node) => visible.has(node.id) || !(isScopedName(node) || (!readsMember && isMember(node)))
  )
}

/** `<label>` is an HTML tag and the `ts` in the types `ts.Node` and `ts.server.Project` a namespace, whatever variable has
 * that name. */
function isTagOrTypeQualifier(user: Node): boolean {
  let qualified = user.parent
  if (/^jsx_\w+_element$/.test(qualified?.type ?? '') && /^[a-z]/.test(user.text)) {
    return true
  }
  while (qualified?.type === 'nested_identifier') {
    qualified = qualified.parent
  }
  return qualified?.type === 'nested_type_identifier'
}

/** Methods and fields that the plain name at the cursor cannot mean: `load()` never calls `this.load`. */
function findMembersOutOfReach(
  tree: Tree,
  sourceText: string,
  symbolName: string,
  definitionNodes: Node[],
  lineNumber: number,
  column: number
): Set<number> {
  const user = findNameNodeAtCursor(tree, symbolName, lineNumber, column)
  const definitionIds = new Set(definitionNodes.map((node) => node.id))
  if (!user || definitionIds.has(user.id) || !isPlainName(user)) {
    return new Set()
  }
  const members = definitionNodes.filter(isMemberHiddenFrom(user))
  // A parameter or loop variable has no definition to open, so an import must not answer for it.
  const isLocalWithoutDefinition =
    members.length > 0 &&
    findNameBindings(sourceText, symbolName, user).some(({ node }) => !definitionIds.has(node.id))
  return new Set(isLocalWithoutDefinition ? [] : members.map((node) => node.id))
}

function isNestedCppFunctionName(node: Node): boolean {
  return node.type === 'identifier' && node.parent?.parent?.type === 'qualified_identifier'
}

function isPlainName(node: Node): boolean {
  const { parent } = node
  return (
    /^(?:identifier|shorthand_property_identifier)$/.test(node.type) &&
    !(parent?.type === 'attribute' && parent.childForFieldName('attribute')?.id === node.id) &&
    !(parent?.type === 'keyword_argument' && parent.childForFieldName('name')?.id === node.id) &&
    !(parent?.type === 'keyword_pattern' && parent.firstNamedChild?.id === node.id) &&
    !(parent?.type === 'dotted_name' && !startsPlainDottedName(node, parent))
  )
}

/** False for `RED` in `case Color.RED` and for the exported `load` in `from fast import load as run`. */
function startsPlainDottedName(node: Node, dotted: Node): boolean {
  return (
    dotted.firstNamedChild?.id === node.id &&
    !/^(?:aliased_import|import_statement|import_from_statement)$/.test(dotted.parent?.type ?? '')
  )
}

function isMemberHiddenFrom(user: Node): (nameNode: Node) => boolean {
  return ({ parent: declaration }) => {
    if (!declaration || isEcmascriptMember(declaration)) {
      return declaration !== null
    }
    const scope = findScope(declaration)
    return scope?.type === 'class_definition' && !isInScope(scope, user)
  }
}

function isModuleLevelName(nameNode: Node, scopeTypes: ReadonlySet<string>): boolean {
  // A Go method's name is a `field_identifier`, reachable only through its receiver.
  return (
    nameNode.type !== 'field_identifier' &&
    !(nameNode.parent && isInsideScope(nameNode.parent, scopeTypes))
  )
}

function isInsideScope(statement: Node, scopeTypes: ReadonlySet<string>): boolean {
  for (let node = statement.parent; node; node = node.parent) {
    if (scopeTypes.has(node.type)) {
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
      // Parameter defaults cannot read what the body declares.
      const body = node.childForFieldName('body')
      const visibleIn = body && nameNode.startIndex >= body.startIndex ? body : node
      return !isCursorInsideSite(lineNumber, column, nodeToSite(visibleIn))
    }
  }
  return false
}

/** A `#name` means the one in the innermost class around the cursor that declares it. */
function keepReachablePrivateNames(nameNodes: Node[], lineNumber: number, column: number): Node[] {
  const classBodyOf = (node: Node) =>
    node.type === 'private_property_identifier' ? node.parent?.parent : null
  let innermost: Node | null = null
  for (const node of nameNodes) {
    const classBody = classBodyOf(node)
    if (
      classBody &&
      isCursorInsideSite(lineNumber, column, nodeToSite(classBody)) &&
      (!innermost || classBody.startIndex > innermost.startIndex)
    ) {
      innermost = classBody
    }
  }
  return nameNodes.filter((node) => {
    const classBody = classBodyOf(node)
    return !classBody || classBody.id === innermost?.id
  })
}

/** The editor's word at the cursor leaves out the `#` of a private class member. */
export function privateNameAtCursor({
  lineText,
  column,
  symbolName
}: Pick<ResolveDefinitionRequest, 'lineText' | 'column' | 'symbolName'>): string | null {
  return textBeforeSymbolAtCursor(lineText, column, symbolName).endsWith('#')
    ? `#${symbolName}`
    : null
}

function textBeforeSymbolAtCursor(lineText: string, column: number, symbolName: string): string {
  const start = lineText.lastIndexOf(symbolName, column - 1)
  return start <= 0 || start + symbolName.length < column - 1 ? '' : lineText.slice(0, start)
}

function isCursorInsideSite(line: number, column: number, site: SymbolDefinitionSite): boolean {
  return !(
    line < site.line ||
    line > site.endLine ||
    (line === site.line && column < site.column) ||
    (line === site.endLine && column > site.endColumn)
  )
}
