import type { Node, Tree } from '@vscode/tree-sitter-wasm'
import { stripScriptComments } from '#shared/text/script-comment-stripping'
import type { TreeSitterGrammarId } from './language-grammar-registry'
import { isHoistedProgramVar } from './lexical-name-scope'
import { NAMED_REEXPORT_PATTERN, parseNamedReexportItem } from './named-reexport-specifiers'
import {
  collectSymbolCaptures,
  isModuleLevelDefinition,
  isOversizedOrMinifiedSource,
  nodeToSite,
  withParsedTree,
  type SymbolDefinitionSite
} from './tree-sitter-runtime'

type BarrelReexportLink = {
  specifier: string
  exportedName: string
  isNamespace?: boolean
  isWildcard?: boolean
}

const MAX_STAR_REEXPORTS_PER_FILE = 8
const MAY_CONTAIN_STAR_REEXPORT = /\bexport(?:\s+type)?\s*\*/
const NAMESPACE_REEXPORT_PATTERN =
  /^[^\S\r\n]*export(?:\s+type)?\s*\*\s*as\s+([$\w]+)\s+from\s*['"]([^'"\n]{1,512})['"]/gm
const WILDCARD_REEXPORT_PATTERN = /^[^\S\r\n]*export\s*\*\s*from\s*['"]([^'"\n]{1,512})['"]/gm
const TYPE_WILDCARD_REEXPORT_PATTERN =
  /^[^\S\r\n]*export\s+type\s*\*\s*from\s*['"]([^'"\n]{1,512})['"]/gm
const DEFAULT_EXPORT_LINE_PATTERN = /\bexport\s+default\b/
const LOCAL_DEFAULT_ALIAS = /\bas\s+default\b/
const LINE_EXPORT_PREFIX = /^[^\S\r\n]*export\s+(?!default\b)/

type ModuleExports = {
  links: BarrelReexportLink[]
  /** Local binding behind `export { local as symbolName }` or `export default local`. */
  localExport: string | null
  importStatementsText?: string
  /** Definitions of the local name (`localExport ?? symbolName`). */
  sites: SymbolDefinitionSite[]
  /** The subset of `sites` declared by a top-level non-default `export` statement; when set, `links` and `localExport` are left empty. */
  exportedSites: SymbolDefinitionSite[]
  /** The `export default local` line, for when `local` leads to no declaration. */
  defaultExportLine?: SymbolDefinitionSite[]
}

export const NO_MODULE_EXPORTS: ModuleExports = {
  links: [],
  localExport: null,
  sites: [],
  exportedSites: []
}

function isExportedBinding(name: Node): boolean {
  let binding = name
  let declaration = name.parent
  while (declaration?.type.endsWith('_pattern')) {
    binding = declaration
    declaration = declaration.parent
  }
  if (!declaration?.childForFieldName('name')?.equals(binding)) {
    return false
  }
  if (declaration.type === 'variable_declarator') {
    declaration = declaration.parent
  }
  if (declaration?.parent?.type === 'ambient_declaration') {
    declaration = declaration.parent
  }
  const statement = declaration?.parent
  if (declaration && statement?.type === 'program') {
    return followsBareExportKeyword(declaration)
  }
  return (
    statement?.type === 'export_statement' &&
    statement.parent?.type === 'program' &&
    !statement.children.some((child) => child?.type === 'default')
  )
}

/** tree-sitter reads an `export` alone on the line before a declaration as an expression statement. */
function followsBareExportKeyword(statement: Node): boolean {
  const previous = statement.previousNamedSibling
  if (previous?.type !== 'expression_statement') {
    return false
  }
  const parts = previous.namedChildren.filter((child) => child?.type !== 'comment')
  return parts.length === 1 && parts[0]?.type === 'identifier' && parts[0].text === 'export'
}

type DefaultExportTarget = { sites: SymbolDefinitionSite[]; identifierName: string | null }

function findDefaultExportTarget(tree: Tree): DefaultExportTarget {
  const statement = tree.rootNode.namedChildren.find(
    (child) =>
      child?.type === 'export_statement' && child.children.some((part) => part?.type === 'default')
  )
  if (!statement) {
    return { sites: [], identifierName: null }
  }
  const declarationName = statement.childForFieldName('declaration')?.childForFieldName('name')
  const value = statement.childForFieldName('value')
  return {
    sites: [nodeToSite(declarationName ?? value ?? statement)],
    identifierName: !declarationName && value?.type === 'identifier' ? value.text : null
  }
}

/**
 * tree-sitter folds code after a syntax error into the error statement, so a definition there
 * counts as exported when its line starts with a non-default `export`, as the link scan reads it.
 */
function isExportedInUnparsedStatement(name: Node, sourceText: string): boolean {
  let statement = name
  while (statement.parent && statement.parent.type !== 'program') {
    statement = statement.parent
  }
  if (!statement.hasError) {
    return false
  }
  const lineStart = sourceText.lastIndexOf('\n', name.startIndex - 1) + 1
  return LINE_EXPORT_PREFIX.test(sourceText.slice(lineStart, name.startIndex))
}

/** Identifier or string-literal module export name (`export { 'a-b' as c }`). */
function moduleExportName(node: Node): string {
  return node.type === 'string' ? node.text.slice(1, -1) : node.text
}

/** Adds `export * from` links for `symbolName`, at most MAX_STAR_REEXPORTS_PER_FILE per module. */
function createWildcardAdder(
  links: BarrelReexportLink[],
  symbolName: string,
  followStars: boolean
): (specifier: string) => void {
  let wildcardsLeft = followStars ? MAX_STAR_REEXPORTS_PER_FILE : 0
  return (specifier) => {
    if (wildcardsLeft > 0) {
      wildcardsLeft -= 1
      links.push({ specifier, exportedName: symbolName, isWildcard: true })
    }
  }
}

/**
 * Text scan for source tree-sitter could not parse or does not need to: a top-level statement
 * with parse errors (re-exports with import attributes, code after a syntax error), a whole
 * minified module, or a module that cannot define the symbol and only re-exports it.
 */
function scanReexportLinks(
  statementText: string,
  symbolName: string,
  links: BarrelReexportLink[],
  addWildcard: (specifier: string) => void
): void {
  const code = stripScriptComments(statementText, false)
  for (const [, body, specifier] of code.matchAll(NAMED_REEXPORT_PATTERN)) {
    for (const rawItem of body.split(',')) {
      const parsed = parseNamedReexportItem(rawItem)
      if (parsed?.exportedName === symbolName) {
        links.push({ specifier, exportedName: parsed.sourceName })
      }
    }
  }
  for (const [, namespaceName, specifier] of code.matchAll(NAMESPACE_REEXPORT_PATTERN)) {
    if (namespaceName === symbolName) {
      links.push({ specifier, exportedName: symbolName, isNamespace: true })
    }
  }
  // Plain stars go first: hover follows only the first link, and the per-file limit is shared.
  for (const pattern of [WILDCARD_REEXPORT_PATTERN, TYPE_WILDCARD_REEXPORT_PATTERN]) {
    for (const [, specifier] of code.matchAll(pattern)) {
      addWildcard(specifier)
    }
  }
}

/** Reads top-level `export ... from` links and the `export { local as symbolName }` entry. */
function readExportStatements(
  root: Node,
  symbolName: string,
  followStars: boolean
): Pick<ModuleExports, 'links' | 'localExport'> {
  const links: BarrelReexportLink[] = []
  let localExport: string | null = null
  const addWildcard = createWildcardAdder(links, symbolName, followStars)
  const hasUnparsedStatements = root.hasError
  for (const statement of root.namedChildren) {
    if (hasUnparsedStatements && statement?.hasError) {
      scanReexportLinks(statement.text, symbolName, links, addWildcard)
      continue
    }
    if (statement?.type !== 'export_statement') {
      continue
    }
    const source = statement.childForFieldName('source')
    const specifier = source ? moduleExportName(source) : ''
    if (source && !specifier) {
      continue
    }
    const clause = statement.namedChildren.find((child) => child?.type === 'export_clause')
    for (const exportSpecifier of clause?.namedChildren ?? []) {
      const nameNode = exportSpecifier?.childForFieldName('name')
      const aliasNode = exportSpecifier?.childForFieldName('alias')
      const name = nameNode ? moduleExportName(nameNode) : ''
      if (!name || (aliasNode ? moduleExportName(aliasNode) : name) !== symbolName) {
        continue
      }
      if (specifier) {
        links.push({ specifier, exportedName: name })
      } else {
        localExport ??= name
      }
    }
    if (clause || !specifier) {
      continue
    }
    const namespace = statement.namedChildren.find((child) => child?.type === 'namespace_export')
    const namespaceName = namespace?.lastChild
    if (namespaceName) {
      if (moduleExportName(namespaceName) === symbolName) {
        links.push({ specifier, exportedName: symbolName, isNamespace: true })
      }
    } else if (statement.children.some((child) => child?.type === '*')) {
      addWildcard(specifier)
    }
  }
  return { links, localExport }
}

/** One parse: the module's links, local export entry and definition sites for `symbolName`. */
export function readModuleExports(
  grammarId: TreeSitterGrammarId,
  sourceText: string,
  symbolName: string
): Promise<ModuleExports> {
  const followStars = symbolName !== 'default' && MAY_CONTAIN_STAR_REEXPORT.test(sourceText)
  const hasSymbol = sourceText.includes(symbolName)
  if (!symbolName || (!hasSymbol && !followStars)) {
    return Promise.resolve(NO_MODULE_EXPORTS)
  }
  const mayDefineSymbol =
    symbolName === 'default'
      ? DEFAULT_EXPORT_LINE_PATTERN.test(sourceText) || LOCAL_DEFAULT_ALIAS.test(sourceText)
      : hasSymbol
  // A line of template text can look exactly like a module statement.
  const hasBacktick = sourceText.includes('`')
  if ((!mayDefineSymbol && !hasBacktick) || isOversizedOrMinifiedSource(sourceText)) {
    const links: BarrelReexportLink[] = []
    scanReexportLinks(
      sourceText,
      symbolName,
      links,
      createWildcardAdder(links, symbolName, followStars)
    )
    return Promise.resolve({ ...NO_MODULE_EXPORTS, links })
  }
  return withParsedTree(
    grammarId,
    sourceText,
    (tree, grammar) => {
      if (!mayDefineSymbol) {
        return {
          ...NO_MODULE_EXPORTS,
          ...readExportStatements(tree.rootNode, symbolName, followStars)
        }
      }
      const hasUnparsedStatements = tree.rootNode.hasError
      const readDefinitions = (name: string) => {
        const definitionNodes = collectSymbolCaptures(tree, grammar, name)?.definitionNodes ?? []
        const exportedNodes = definitionNodes.filter(
          (node) =>
            isExportedBinding(node) ||
            (hasUnparsedStatements && isExportedInUnparsedStatement(node, sourceText))
        )
        return { definitionNodes, exportedSites: exportedNodes.map(nodeToSite) }
      }
      // A module exports a name once, so an exported declaration needs no export statement walk.
      const ownDefinitions = symbolName === 'default' ? null : readDefinitions(symbolName)
      if (ownDefinitions && ownDefinitions.exportedSites.length > 0) {
        const { definitionNodes, exportedSites } = ownDefinitions
        return { ...NO_MODULE_EXPORTS, sites: definitionNodes.map(nodeToSite), exportedSites }
      }
      const { links, localExport } = readExportStatements(tree.rootNode, symbolName, followStars)
      const localName = localExport ?? symbolName
      const importsFor = (name: string) =>
        hasBacktick && !hasUnparsedStatements
          ? tree.rootNode.namedChildren
              .flatMap((node) => (node?.type === 'import_statement' ? [node.text] : []))
              .filter((text) => text.includes(name))
              .join('\n')
          : undefined
      if (localName === 'default') {
        const { identifierName, sites } = findDefaultExportTarget(tree)
        if (!identifierName) {
          return { links, localExport, sites, exportedSites: [] }
        }
        const definitionNodes =
          collectSymbolCaptures(tree, grammar, identifierName)?.definitionNodes ?? []
        return {
          links,
          localExport: identifierName,
          importStatementsText: importsFor(identifierName),
          sites: definitionNodes.filter(isModuleLevelDefinition).map(nodeToSite),
          exportedSites: [],
          defaultExportLine: sites
        }
      }
      const { definitionNodes, exportedSites } =
        ownDefinitions && localName === symbolName ? ownDefinitions : readDefinitions(localName)
      // `export { name }` can only refer to a module binding. A nested declaration must not hide an import.
      const bindings = localExport
        ? definitionNodes.filter(
            (node) => isModuleLevelDefinition(node) || isHoistedProgramVar(node)
          )
        : definitionNodes.filter((node) => node.parent?.type !== 'method_signature')
      const localNodes =
        localExport || links.length > 0 || bindings.length > 0 ? bindings : definitionNodes
      return {
        links,
        localExport,
        importStatementsText:
          localExport && !localNodes.length ? importsFor(localExport) : undefined,
        sites: localNodes.map(nodeToSite),
        exportedSites
      }
    },
    NO_MODULE_EXPORTS
  )
}
