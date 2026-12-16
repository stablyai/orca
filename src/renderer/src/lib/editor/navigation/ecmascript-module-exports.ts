import type { Node, Tree } from '@vscode/tree-sitter-wasm'
import { stripScriptComments } from '../../../../../shared/text/script-comment-stripping'
import type { LocalSymbolImport } from './import-path-resolver'
import type { TreeSitterGrammarId } from './language-grammar-registry'
import {
  collectSymbolCaptures,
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
const MAY_CONTAIN_STAR_REEXPORT = /\bexport\s+(?:type\s+)?\*/
const NAMED_REEXPORT_PATTERN =
  /^[^\S\r\n]*export\s+(?:type\s+)?\{([^};]{0,2048})\}\s*from\s*['"]([^'"\n]{1,512})['"]/gm
const NAMESPACE_REEXPORT_PATTERN =
  /^[^\S\r\n]*export\s+(?:type\s+)?\*\s+as\s+([$\w]+)\s+from\s*['"]([^'"\n]{1,512})['"]/gm
const WILDCARD_REEXPORT_PATTERN = /^[^\S\r\n]*export\s+\*\s+from\s*['"]([^'"\n]{1,512})['"]/gm
const ALIAS_EXPORT_PATTERN = /^([$\w]+)\s+as\s+([$\w]+)$/
const DEFAULT_EXPORT_LINE_PATTERN = /\bexport\s+default\b/
const LOCAL_DEFAULT_ALIAS = /\bas\s+default\b/
const LINE_EXPORT_PREFIX = /^[^\S\r\n]*export\s+(?!default\b)/
// Covers realistic re-exports (body capped at 2048, specifier at 512); a longer one is missed and falls back.
const MAX_REEXPORT_STATEMENT_CHARS = 4096

type ModuleExports = {
  links: BarrelReexportLink[]
  /** Local binding behind `export { local as symbolName }`. */
  localExport: string | null
  /** Definitions of the local name (`localExport ?? symbolName`). */
  sites: SymbolDefinitionSite[]
  /** The subset of `sites` declared by a top-level non-default `export` statement; when set, `links` and `localExport` are left empty. */
  exportedSites: SymbolDefinitionSite[]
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

function findDefaultExportSites(tree: Tree): SymbolDefinitionSite[] {
  for (const child of tree.rootNode.namedChildren) {
    if (!child || child.type !== 'export_statement') {
      continue
    }
    if (!child.children.some((part) => part?.type === 'default')) {
      continue
    }
    const targetNode =
      child.childForFieldName('declaration')?.childForFieldName('name') ??
      child.childForFieldName('value') ??
      child
    return [nodeToSite(targetNode)]
  }
  return []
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
      const item = rawItem.replace(/^\s*type\s+/, '').trim()
      const alias = ALIAS_EXPORT_PATTERN.exec(item)
      if (item && (alias ? alias[2] : item) === symbolName) {
        links.push({ specifier, exportedName: alias ? alias[1] : item })
      }
    }
  }
  for (const [, namespaceName, specifier] of code.matchAll(NAMESPACE_REEXPORT_PATTERN)) {
    if (namespaceName === symbolName) {
      links.push({ specifier, exportedName: symbolName, isNamespace: true })
    }
  }
  for (const [, specifier] of code.matchAll(WILDCARD_REEXPORT_PATTERN)) {
    addWildcard(specifier)
  }
}

/** Finds the `export { ... } from` binding of `symbolName` in the statement spanning the 1-based cursor, scanning a bounded window. */
export function findNamedReexportAtCursor(
  sourceText: string,
  lineNumber: number,
  column: number,
  symbolName: string
): LocalSymbolImport | null {
  let lineStart = 0
  for (let line = 1; line < lineNumber; line++) {
    lineStart = sourceText.indexOf('\n', lineStart) + 1
    if (lineStart === 0) {
      return null
    }
  }
  const cursor = lineStart + column - 1
  const searchFrom = Math.max(0, cursor - MAX_REEXPORT_STATEMENT_CHARS)
  if (lineStart < searchFrom) {
    return null
  }
  // Statements begin at a line start, so the window opens at the first one in range.
  const windowStart = searchFrom === 0 ? 0 : sourceText.indexOf('\n', searchFrom - 1) + 1
  const scanText = sourceText.slice(windowStart, cursor + MAX_REEXPORT_STATEMENT_CHARS)
  for (const match of scanText.matchAll(NAMED_REEXPORT_PATTERN)) {
    const start = windowStart + match.index
    if (start > cursor) {
      break
    }
    // Monaco reports the word at its right edge too, so the statement end counts as inside.
    if (cursor <= start + match[0].length) {
      const links: BarrelReexportLink[] = []
      scanReexportLinks(match[0], symbolName, links, () => {})
      const link = links[0]
      return link
        ? {
            specifier: link.specifier,
            importedName: link.exportedName,
            ...(link.exportedName === 'default' ? { isDefault: true } : {})
          }
        : null
    }
  }
  return null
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
  if (!mayDefineSymbol || isOversizedOrMinifiedSource(sourceText)) {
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
      const hasUnparsedStatements = tree.rootNode.hasError
      const readDefinitions = (name: string): Pick<ModuleExports, 'sites' | 'exportedSites'> => {
        const definitionNodes = collectSymbolCaptures(tree, grammar, name)?.definitionNodes ?? []
        const exportedNodes = definitionNodes.filter(
          (node) =>
            isExportedBinding(node) ||
            (hasUnparsedStatements && isExportedInUnparsedStatement(node, sourceText))
        )
        return {
          sites: definitionNodes.map(nodeToSite),
          exportedSites: exportedNodes.map(nodeToSite)
        }
      }
      // A module exports a name once, so an exported declaration needs no export statement walk.
      const ownDefinitions = symbolName === 'default' ? null : readDefinitions(symbolName)
      if (ownDefinitions && ownDefinitions.exportedSites.length > 0) {
        return { ...NO_MODULE_EXPORTS, ...ownDefinitions }
      }
      const { links, localExport } = readExportStatements(tree.rootNode, symbolName, followStars)
      const localName = localExport ?? symbolName
      if (localName === 'default') {
        return { links, localExport, sites: findDefaultExportSites(tree), exportedSites: [] }
      }
      const definitions =
        ownDefinitions && localName === symbolName ? ownDefinitions : readDefinitions(localName)
      return { links, localExport, ...definitions }
    },
    NO_MODULE_EXPORTS
  )
}
