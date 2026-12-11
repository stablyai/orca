import type { Language, Parser, Query } from '@vscode/tree-sitter-wasm'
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

/**
 * Emscripten's built-in WASM loader rejects `file://` URLs in packaged Electron builds
 * (`isFileURI` skips `fetch` and falls back to Node `fs`). Pre-fetching raw bytes avoids that
 * path and works identically across `http://` dev, `file://` packaged Electron, and web.
 */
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
      const baseInitOptions: { locateFile: () => string; wasmBinary?: Uint8Array } = {
        locateFile: () => wasmLocation,
        ...(wasmBinary ? { wasmBinary } : {})
      }
      await module.Parser.init(baseInitOptions)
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

export async function findDefinitionsInText(
  grammarId: TreeSitterGrammarId,
  sourceText: string,
  symbolName: string
): Promise<SymbolDefinitionSite[]> {
  if (!symbolName || !sourceText.includes(symbolName)) {
    return []
  }
  let parser: Parser
  let grammar: LoadedGrammar | null
  try {
    const [runtime, loaded] = await Promise.all([ensureRuntime(), loadGrammar(grammarId)])
    parser = runtime.parser
    grammar = loaded
  } catch {
    return []
  }
  if (!grammar) {
    return []
  }
  parser.setLanguage(grammar.language)
  const tree = parser.parse(sourceText)
  if (!tree) {
    return []
  }
  try {
    const captures = grammar.query.captures(tree.rootNode)
    const seen = new Set<string>()
    const matches: SymbolDefinitionSite[] = []
    for (const capture of captures) {
      if (capture.name !== 'name' || capture.node.text !== symbolName) {
        continue
      }
      const line = capture.node.startPosition.row + 1
      const column = capture.node.startPosition.column + 1
      const endLine = capture.node.endPosition.row + 1
      const endColumn = capture.node.endPosition.column + 1
      const key = `${line}:${column}`
      if (seen.has(key)) {
        continue
      }
      seen.add(key)
      matches.push({ line, column, endLine, endColumn })
    }
    return matches
  } finally {
    // Always release WASM heap memory immediately after extracting coordinates.
    tree.delete()
  }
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
  let parser: Parser
  let grammar: LoadedGrammar | null
  try {
    const [runtime, loaded] = await Promise.all([ensureRuntime(), loadGrammar(grammarId)])
    parser = runtime.parser
    grammar = loaded
  } catch {
    return []
  }
  if (!grammar) {
    return []
  }
  parser.setLanguage(grammar.language)
  const tree = parser.parse(sourceText)
  if (!tree) {
    return []
  }
  try {
    for (const child of tree.rootNode.namedChildren) {
      if (!child || child.type !== 'export_statement') {
        continue
      }
      const hasDefault = child.children.some((part) => part?.type === 'default')
      if (!hasDefault) {
        continue
      }
      const targetNode =
        child.childForFieldName('declaration')?.childForFieldName('name') ??
        child.childForFieldName('value') ??
        child
      return [
        {
          line: targetNode.startPosition.row + 1,
          column: targetNode.startPosition.column + 1,
          endLine: targetNode.endPosition.row + 1,
          endColumn: targetNode.endPosition.column + 1
        }
      ]
    }
    return []
  } finally {
    tree.delete()
  }
}
