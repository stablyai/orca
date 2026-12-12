import type { Language, Node, Parser, Query, Tree } from '@vscode/tree-sitter-wasm'
import { getGrammarSpec, type TreeSitterGrammarId } from './language-grammar-registry'

export type SymbolDefinitionSite = {
  /** 1-based line number. */
  line: number
  /** 1-based start column. */
  column: number
  /** 1-based end line number. */
  endLine: number
  /** 1-based end column. */
  endColumn: number
}

export const MAX_PARSE_BYTES = 512 * 1024
const MAX_FIRST_LINE_CHARS = 4_000

type TreeSitterModule = {
  Parser: typeof Parser
  Language: typeof Language
  Query: typeof Query
}

export type LoadedGrammar = {
  language: Language
  query: Query
}

let runtimePromise: Promise<{ module: TreeSitterModule; parser: Parser }> | null = null
const grammarPromises = new Map<TreeSitterGrammarId, Promise<LoadedGrammar | null>>()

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

async function loadGrammar(grammarId: TreeSitterGrammarId): Promise<LoadedGrammar | null> {
  const existing = grammarPromises.get(grammarId)
  if (existing) {
    return existing
  }
  const spec = getGrammarSpec(grammarId)
  const pending = (async (): Promise<LoadedGrammar | null> => {
    try {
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

export async function loadParserAndGrammar(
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
    tree = loaded.parser.parse(sourceText)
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
      collectSymbolCaptures(tree, grammar, symbolName).definitionNodes.map(nodeToSite),
    []
  )
}

/** One pass over the definition query: unique `@name` nodes named `symbolName` and every `@import` statement node. */
export function collectSymbolCaptures(
  tree: Tree,
  grammar: LoadedGrammar,
  symbolName: string
): { definitionNodes: Node[]; importNodes: Node[] } {
  const seen = new Set<number>()
  const definitionNodes: Node[] = []
  const importNodes: Node[] = []
  for (const { name, node } of grammar.query.captures(tree.rootNode)) {
    if (name === 'import') {
      importNodes.push(node)
    } else if (name === 'name' && node.text === symbolName && !seen.has(node.startIndex)) {
      seen.add(node.startIndex)
      definitionNodes.push(node)
    }
  }
  return { definitionNodes, importNodes }
}

const DEFAULT_EXPORT_LINE_PATTERN = /\bexport\s+default\b/

/** Locates an `export default` declaration site in JS/TS source text for default-import jumps. */
export async function findDefaultExportInText(
  grammarId: TreeSitterGrammarId,
  sourceText: string
): Promise<SymbolDefinitionSite[]> {
  if (!DEFAULT_EXPORT_LINE_PATTERN.test(sourceText)) {
    return []
  }
  return withParsedTree(
    grammarId,
    sourceText,
    (tree) => {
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
    },
    []
  )
}

export function nodeToSite(node: Node): SymbolDefinitionSite {
  return {
    line: node.startPosition.row + 1,
    column: node.startPosition.column + 1,
    endLine: node.endPosition.row + 1,
    endColumn: node.endPosition.column + 1
  }
}
