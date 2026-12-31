import type { Language, Node, Parser, Query, Tree } from '@vscode/tree-sitter-wasm'
import {
  getGrammarSpec,
  type PluginGrammarId,
  type PluginGrammarSource,
  type TreeSitterGrammarId
} from './language-grammar-registry'
import { findScope, hasPythonExportConflict } from './lexical-name-scope'

export type SymbolDefinitionSite = {
  /** 1-based line number. */
  line: number
  /** 1-based start column. */
  column: number
  /** 1-based end line number. */
  endLine: number
  /** 1-based end column. */
  endColumn: number
  /** The line as parsed, to find it again under unsaved edits. */
  lineContent?: string
}

export const MAX_PARSE_BYTES = 512 * 1024
const MAX_FIRST_LINE_CHARS = 4_000

type TreeSitterModule = {
  Parser: typeof Parser
  Language: typeof Language
  Query: typeof Query
}

type LoadedGrammar = {
  language: Language
  query: Query
}

let runtimePromise: Promise<{ module: TreeSitterModule; parser: Parser }> | null = null
const grammarPromises = new Map<TreeSitterGrammarId, Promise<LoadedGrammar | null>>()
const pluginSources = new Map<TreeSitterGrammarId, PluginGrammarSource>()

export async function addPluginGrammar(
  grammarId: PluginGrammarId,
  source: PluginGrammarSource
): Promise<void> {
  pluginSources.set(grammarId, source)
}

export function isOversizedOrMinifiedSource(sourceText: string): boolean {
  if (sourceText.length > MAX_PARSE_BYTES) {
    return true
  }
  const firstNewline = sourceText.indexOf('\n')
  const firstLineLength = firstNewline === -1 ? sourceText.length : firstNewline
  return firstLineLength > MAX_FIRST_LINE_CHARS
}

function isTreeSitterModule(value: unknown): value is TreeSitterModule {
  return (
    typeof value === 'object' &&
    value !== null &&
    'Parser' in value &&
    'Language' in value &&
    'Query' in value &&
    typeof value.Parser === 'function' &&
    typeof value.Language === 'function' &&
    typeof value.Query === 'function'
  )
}

function isBrowserFetchableUrl(location: string): boolean {
  return /^(?:https?:|file:|blob:|data:|\/)/i.test(location) && globalThis.location !== undefined
}

async function fetchWasmBytesIfBrowser(location: string): Promise<Uint8Array | null> {
  if (!isBrowserFetchableUrl(location)) {
    return null
  }
  const response = await fetch(location)
  if (!response.ok) {
    throw new Error(`Failed to fetch tree-sitter WASM (${response.status}): ${location}`)
  }
  return new Uint8Array(await response.arrayBuffer())
}

async function loadTreeSitterModule(): Promise<TreeSitterModule> {
  const imported: unknown = await import('@vscode/tree-sitter-wasm')
  if (isTreeSitterModule(imported)) {
    return imported
  }
  if (typeof imported === 'object' && imported !== null && 'default' in imported) {
    const fallback = Reflect.get(imported, 'default')
    if (isTreeSitterModule(fallback)) {
      return fallback
    }
  }
  throw new Error('Failed to load @vscode/tree-sitter-wasm runtime')
}

async function resolveCoreWasmLocation(): Promise<string> {
  const asset = await import('@vscode/tree-sitter-wasm/wasm/tree-sitter.wasm?url')
  return asset.default
}

async function ensureRuntime(): Promise<{ module: TreeSitterModule; parser: Parser }> {
  if (!runtimePromise) {
    runtimePromise = (async () => {
      const [module, wasmLocation] = await Promise.all([
        loadTreeSitterModule(),
        resolveCoreWasmLocation()
      ])
      const wasmBinary = await fetchWasmBytesIfBrowser(wasmLocation)
      const initOptions: { locateFile: () => string; wasmBinary?: Uint8Array } = {
        locateFile: () => wasmLocation,
        ...(wasmBinary ? { wasmBinary } : {})
      }
      await module.Parser.init(initOptions)
      const parser = new module.Parser()
      return { module, parser }
    })().catch((error: unknown) => {
      runtimePromise = null
      throw error
    })
  }
  return runtimePromise
}

async function loadPluginGrammar(
  grammarId: TreeSitterGrammarId,
  source: PluginGrammarSource
): Promise<LoadedGrammar | null> {
  const { module } = await ensureRuntime()
  try {
    const language = await module.Language.load(source.wasm)
    return { language, query: new module.Query(language, source.definitionQuery) }
  } catch (error) {
    // Kept as failed: a broken parser or query would fail again on every cursor move.
    console.warn(`[plugins] ${grammarId} has no code navigation:`, error)
    return null
  }
}

async function loadGrammar(grammarId: TreeSitterGrammarId): Promise<LoadedGrammar | null> {
  const existing = grammarPromises.get(grammarId)
  if (existing) {
    return existing
  }
  const plugin = pluginSources.get(grammarId)
  const pending = (async (): Promise<LoadedGrammar | null> => {
    try {
      if (plugin) {
        return await loadPluginGrammar(grammarId, plugin)
      }
      const spec = getGrammarSpec(grammarId)
      const [{ module }, wasmAsset] = await Promise.all([ensureRuntime(), spec.loadWasmUrl()])
      const wasmBytes = await fetchWasmBytesIfBrowser(wasmAsset.default)
      const language = await module.Language.load(wasmBytes ?? wasmAsset.default)
      const query = new module.Query(language, spec.definitionQuery)
      return { language, query }
    } catch {
      grammarPromises.delete(grammarId)
      return null
    }
  })()
  grammarPromises.set(grammarId, pending)
  return pending
}

async function loadParserAndGrammar(
  grammarId: TreeSitterGrammarId
): Promise<{ parser: Parser; grammar: LoadedGrammar } | null> {
  try {
    const [runtime, grammar] = await Promise.all([ensureRuntime(), loadGrammar(grammarId)])
    if (!grammar) {
      return null
    }
    return { parser: runtime.parser, grammar }
  } catch {
    return null
  }
}

// Only the dedicated worker retains a tree, bounded by its idle lifetime.
let reuseTree = false
let lastParse: { grammar: LoadedGrammar; sourceText: string; tree: Tree } | undefined

export function enableTreeReuse(): void {
  reuseTree = true
}

export async function withParsedTree<T>(
  grammarId: TreeSitterGrammarId,
  sourceText: string,
  fn: (tree: Tree, grammar: LoadedGrammar) => T,
  fallback: T
): Promise<T> {
  if (!sourceText || isOversizedOrMinifiedSource(sourceText)) {
    return fallback
  }
  const loaded = await loadParserAndGrammar(grammarId)
  if (!loaded) {
    return fallback
  }
  let tree: Tree | null = null
  try {
    if (lastParse?.grammar === loaded.grammar && lastParse.sourceText === sourceText) {
      tree = lastParse.tree
      return fn(tree, loaded.grammar)
    }
    lastParse?.tree.delete()
    lastParse = undefined
    loaded.parser.setLanguage(loaded.grammar.language)
    const parseDeadline = performance.now() + 1000
    tree = loaded.parser.parse(sourceText, null, {
      progressCallback: () => performance.now() > parseDeadline
    })
    if (!tree) {
      return fallback
    }
    if (reuseTree) {
      lastParse = { grammar: loaded.grammar, sourceText, tree }
    }
    return fn(tree, loaded.grammar)
  } catch {
    lastParse = undefined
    // Reset runtime if WASM traps/OOMs so subsequent smaller parses can recover cleanly.
    runtimePromise = null
    grammarPromises.clear()
    return fallback
  } finally {
    if (tree !== lastParse?.tree) {
      tree?.delete()
    }
  }
}

export async function findDefinitionsInText(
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
    (tree, grammar) =>
      collectSymbolCaptures(tree, grammar, symbolName)?.definitionNodes.map(nodeToSite) ?? [],
    []
  )
}

const QUERY_TIMEOUT_MS = 500

/** One pass over the definition query: unique `@name` nodes named `symbolName` and every `@import` statement node.
 * Returns null if the query times out or truncates, so callers fall back instead of treating partial captures as complete. */
export function collectSymbolCaptures(
  tree: Tree,
  grammar: LoadedGrammar,
  symbolName: string,
  cursor?: { grammarId: TreeSitterGrammarId; lineNumber: number }
): { definitionNodes: Node[]; importNodes: Node[]; localFunctions?: Node[] } | null {
  const seenDefinitions = new Set<number>()
  const seenImports = new Set<number>()
  const definitionNodes: Node[] = []
  const importNodes: Node[] = []
  const localFunctions: Node[] | undefined = cursor?.grammarId === 'csharp' ? [] : undefined
  let timedOut = false
  const queryDeadline = performance.now() + QUERY_TIMEOUT_MS
  // Why: query.matches honors progressCallback in @vscode/tree-sitter-wasm 0.3.1, whereas timeoutMicros on captures truncates silently.
  const matches = grammar.query.matches(tree.rootNode, {
    progressCallback: () => {
      if (performance.now() > queryDeadline) {
        timedOut = true
        return true
      }
      return false
    }
  })
  if (timedOut || grammar.query.didExceedMatchLimit()) {
    return null
  }
  for (const match of matches) {
    for (const { name, node } of match.captures) {
      if (name === 'import' && !seenImports.has(node.startIndex)) {
        seenImports.add(node.startIndex)
        importNodes.push(node)
      } else if (
        localFunctions &&
        name === 'outline_name' &&
        node.text === symbolName &&
        node.parent?.type === 'local_function_statement'
      ) {
        localFunctions.push(node)
      } else if (
        name === 'name' &&
        node.text === symbolName &&
        !seenDefinitions.has(node.startIndex) &&
        !(node.parent && isOverloadSignature(node.parent))
      ) {
        seenDefinitions.add(node.startIndex)
        definitionNodes.push(node)
      }
    }
  }
  // `try: from fast import load` / `except ImportError: load = None`: the import leads to the definition, the fallback hides it.
  const unconditional = definitionNodes.filter((node) => !isPythonConditionalAssignment(node))
  if (
    unconditional.length < definitionNodes.length &&
    importNodes.some(
      (node) => bindsPythonName(node, symbolName) && isVisibleImport(node, cursor?.lineNumber)
    )
  ) {
    return { definitionNodes: unconditional, importNodes }
  }
  // An export of a module-level name (`exports.save = wrap(save)`) is not a second definition of it.
  const declarations = definitionNodes.filter((node) => !isCommonJsExportName(node))
  return {
    definitionNodes: declarations.some(isModuleLevelDefinition) ? declarations : definitionNodes,
    localFunctions,
    importNodes
  }
}

/** Only follow a single unconditional rename. A competing import (including a star)
 * or a platform-dependent branch needs the workspace search to keep all candidates. */
export async function findPythonReexportAlias(sourceText: string, symbolName: string) {
  return withParsedTree(
    'python',
    sourceText,
    (tree, grammar) => {
      const captures = !tree.rootNode.hasError && collectSymbolCaptures(tree, grammar, symbolName)
      if (
        !captures ||
        captures.definitionNodes.some(
          (node) => !node.parent || findScope(node.parent)?.type !== 'function_definition'
        )
      ) {
        return null
      }
      const bindings = captures.importNodes.filter(
        (node) => bindsPythonName(node, symbolName) && isVisibleImport(node)
      )
      const statement = bindings[0]
      if (
        bindings.length !== 1 ||
        statement?.parent?.type !== 'module' ||
        statement.type !== 'import_from_statement'
      ) {
        return null
      }
      const specifier = statement.childForFieldName('module_name')?.text
      const names = pythonNamesBoundTo(statement, symbolName)
      const importedName = names[0]?.childForFieldName('name')?.text
      if (
        names.length !== 1 ||
        !specifier?.startsWith('.') ||
        /^\.+$/.test(specifier) ||
        !importedName ||
        importedName === symbolName
      ) {
        return null
      }
      return hasPythonExportConflict(sourceText, symbolName, statement)
        ? null
        : { specifier, importedName }
    },
    null
  )
}

/** `import a.b` binds `a`, `import X as Y` binds `Y`, and `import *` may bind any name. */
export function bindsPythonName(statement: Node, symbolName: string): boolean {
  return (
    statement.namedChildren.some((child) => child?.type === 'wildcard_import') ||
    pythonNamesBoundTo(statement, symbolName).length > 0
  )
}

function pythonNamesBoundTo(statement: Node, symbolName: string) {
  return statement
    .childrenForFieldName('name')
    .filter((name) => (name?.childForFieldName('alias') ?? name?.firstChild)?.text === symbolName)
}

/** An import inside a function binds its name only there; one in a class body is not visible even in its methods. */
function isVisibleImport(statement: Node, cursorLine = 0): boolean {
  for (let node = statement.parent; node; node = node.parent) {
    if (node.type === 'class_definition') {
      return false
    }
    if (node.type === 'function_definition') {
      return cursorLine > node.startPosition.row + 1 && cursorLine <= node.endPosition.row + 1
    }
  }
  return true
}

function isPythonConditionalAssignment(name: Node): boolean {
  const assignment = name.parent?.type === 'assignment' ? name.parent : name.parent?.parent
  return assignment?.type === 'assignment' && assignment.parent?.parent?.type === 'block'
}

/** Definition captures under these parents are only CommonJS exports: `exports.find = ...` and `module.exports = { find: ... }`. */
export function isCommonJsExportName(name: Node): boolean {
  const parentType = name.parent?.type
  return parentType === 'member_expression' || parentType === 'pair'
}

const ECMASCRIPT_MEMBER_TYPE =
  /^(?:method_definition|method_signature|abstract_method_signature|public_field_definition|field_definition)$/

export function isEcmascriptMember(declaration: Node): boolean {
  return ECMASCRIPT_MEMBER_TYPE.test(declaration.type)
}

const MODULE_LEVEL_ANCESTOR =
  /^(?:program|export_statement|expression_statement|function_signature|internal_module|module|variable_declarator|\w+_(?:declaration|pattern))$/

/** False for names declared inside a function, class, object or block. */
export function isModuleLevelDefinition(name: Node): boolean {
  for (let ancestor = name.parent; ancestor; ancestor = ancestor.parent) {
    if (!MODULE_LEVEL_ANCESTOR.test(ancestor.type)) {
      return false
    }
  }
  return true
}

/** TypeScript treats a function or class method signature as a declaration only in ambient context; elsewhere it overloads the implementation that follows it. */
export function isOverloadSignature(decl: Node): boolean {
  const isClassMethod = decl.type === 'method_signature' && decl.parent?.type === 'class_body'
  if (decl.type !== 'function_signature' && !isClassMethod) {
    return false
  }
  for (let ancestor = decl.parent; ancestor; ancestor = ancestor.parent) {
    if (ancestor.type === 'ambient_declaration') {
      return false
    }
  }
  return true
}

export function nodeToSite(node: Node): SymbolDefinitionSite {
  return {
    line: node.startPosition.row + 1,
    column: node.startPosition.column + 1,
    endLine: node.endPosition.row + 1,
    endColumn: node.endPosition.column + 1
  }
}
