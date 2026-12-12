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
  return /^(?:https?:|file:|blob:|data:|\/)/i.test(location) && typeof window !== 'undefined'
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

/** Parses `sourceText` under size/minified guards and guarantees `tree.delete()` on every path. */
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
    loaded.parser.setLanguage(loaded.grammar.language)
    tree = loaded.parser.parse(sourceText)
    if (!tree) {
      return fallback
    }
    return fn(tree, loaded.grammar)
  } catch {
    // Reset runtime if WASM traps/OOMs so subsequent smaller parses can recover cleanly.
    runtimePromise = null
    grammarPromises.clear()
    return fallback
  } finally {
    tree?.delete()
  }
}

function pythonScope(node: Node | null): Node | null {
  for (let current = node; current; current = current.parent) {
    if (current.type === 'block') {
      const owner = current.parent
      if (owner?.type === 'function_definition' || owner?.type === 'class_definition') {
        return owner
      }
    }
    if (current.type === 'module') {
      return current
    }
  }
  return null
}

function pythonVisibleScopes(root: Node, row: number, column: number): number[] {
  const scopes: number[] = []
  let scope = pythonScope(root.descendantForPosition({ row, column }))
  while (scope) {
    // In Python, a class namespace isn't visible as an enclosing scope inside its methods.
    if (scopes.length === 0 || scope.type !== 'class_definition') {
      scopes.push(scope.id)
    }
    scope = pythonScope(scope.parent)
  }
  return scopes
}

export async function findDefinitionsInText(
  grammarId: TreeSitterGrammarId,
  sourceText: string,
  symbolName: string,
  cursor?: { lineNumber: number; column: number }
): Promise<SymbolDefinitionSite[]> {
  if (!symbolName || !sourceText.includes(symbolName)) {
    return []
  }
  return withParsedTree(
    grammarId,
    sourceText,
    (tree, grammar) => {
      const scopes =
        grammarId === 'python' && cursor
          ? pythonVisibleScopes(tree.rootNode, cursor.lineNumber - 1, cursor.column - 1)
          : null
      let nearestScope = Infinity
      const seen = new Set<string>()
      const matches: SymbolDefinitionSite[] = []
      for (const capture of grammar.query.captures(tree.rootNode)) {
        if (capture.name !== 'name' || capture.node.text !== symbolName) {
          continue
        }
        if (scopes) {
          const scope = pythonScope(capture.node)?.id
          const rank = scope === undefined ? -1 : scopes.indexOf(scope)
          if (rank < 0 || rank > nearestScope) {
            continue
          }
          if (rank < nearestScope) {
            nearestScope = rank
            matches.length = 0
            seen.clear()
          }
        }
        const site = nodeToSite(capture.node)
        const key = `${site.line}:${site.column}`
        if (!seen.has(key)) {
          seen.add(key)
          matches.push(site)
        }
      }
      return matches
    },
    []
  )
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
