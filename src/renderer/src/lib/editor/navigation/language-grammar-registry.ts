import {
  matchPluginFile,
  pluginFileMatchRank,
  type PluginFileMatch
} from '#shared/plugins/contributions/plugin-file-match'
import { NAVIGABLE_PLUGIN_SYNTAX_LANGUAGE_IDS } from '../../monaco-languages/plugin-syntax-slot-pool'
import {
  TS_COMMON_DEFINITIONS,
  JS_DEFINITIONS,
  PYTHON_DEFINITIONS,
  GO_DEFINITIONS,
  RUST_DEFINITIONS,
  JAVA_DEFINITIONS,
  CPP_DEFINITIONS,
  CSHARP_DEFINITIONS,
  RUBY_DEFINITIONS,
  PHP_DEFINITIONS,
  BASH_DEFINITIONS
} from './language-definition-queries'

/** A plugin language, by syntax id and revision, so an update never reuses an older parser. */
export type PluginGrammarId = `plugin:${string}`

export function isPluginGrammarId(id: string): id is PluginGrammarId {
  return id.startsWith('plugin:')
}

export type TreeSitterGrammarId =
  | PluginGrammarId
  | 'typescript'
  | 'tsx'
  | 'javascript'
  | 'python'
  | 'go'
  | 'rust'
  | 'java'
  | 'cpp'
  | 'csharp'
  | 'ruby'
  | 'php'
  | 'bash'

export type LanguageFamilyId = BuiltInLanguageFamilyId | PluginGrammarId

export type BuiltInLanguageFamilyId =
  | 'ecmascript'
  | 'python'
  | 'go'
  | 'rust'
  | 'java'
  | 'cpp'
  | 'csharp'
  | 'ruby'
  | 'php'
  | 'bash'

export type GrammarSpec = {
  id: TreeSitterGrammarId
  family: LanguageFamilyId
}

type BuiltInGrammarSpec = GrammarSpec & {
  monacoLanguageIds: readonly string[]
  extensions: readonly string[]
  loadWasmUrl: () => Promise<{ default: string }>
  /** `@name` captures definition names; `@outline_name` captures names listed only in Go to Symbol, never as Go to Definition targets; `@import` captures real import statements. */
  definitionQuery: string
}

export type PluginGrammarSource = { wasm: Uint8Array; definitionQuery: string }

export type PluginGrammarSpec = GrammarSpec &
  PluginFileMatch & {
    id: PluginGrammarId
    syntaxId: string
    load: () => Promise<PluginGrammarSource | null>
  }

export const GRAMMAR_SPECS: readonly BuiltInGrammarSpec[] = [
  {
    id: 'typescript',
    family: 'ecmascript',
    monacoLanguageIds: ['typescript'],
    extensions: ['.ts', '.mts', '.cts'],
    loadWasmUrl: () => import('@vscode/tree-sitter-wasm/wasm/tree-sitter-typescript.wasm?url'),
    definitionQuery: TS_COMMON_DEFINITIONS
  },
  {
    id: 'tsx',
    family: 'ecmascript',
    monacoLanguageIds: ['typescriptreact'],
    extensions: ['.tsx'],
    loadWasmUrl: () => import('@vscode/tree-sitter-wasm/wasm/tree-sitter-tsx.wasm?url'),
    definitionQuery: TS_COMMON_DEFINITIONS
  },
  {
    id: 'javascript',
    family: 'ecmascript',
    monacoLanguageIds: ['javascript', 'javascriptreact'],
    extensions: ['.js', '.jsx', '.mjs', '.cjs'],
    loadWasmUrl: () => import('@vscode/tree-sitter-wasm/wasm/tree-sitter-javascript.wasm?url'),
    definitionQuery: JS_DEFINITIONS
  },
  {
    id: 'python',
    family: 'python',
    monacoLanguageIds: ['python'],
    extensions: ['.py', '.pyi', '.pyw'],
    loadWasmUrl: () => import('@vscode/tree-sitter-wasm/wasm/tree-sitter-python.wasm?url'),
    definitionQuery: PYTHON_DEFINITIONS
  },
  {
    id: 'go',
    family: 'go',
    monacoLanguageIds: ['go'],
    extensions: ['.go'],
    loadWasmUrl: () => import('@vscode/tree-sitter-wasm/wasm/tree-sitter-go.wasm?url'),
    definitionQuery: GO_DEFINITIONS
  },
  {
    id: 'rust',
    family: 'rust',
    monacoLanguageIds: ['rust'],
    extensions: ['.rs'],
    loadWasmUrl: () => import('@vscode/tree-sitter-wasm/wasm/tree-sitter-rust.wasm?url'),
    definitionQuery: RUST_DEFINITIONS
  },
  {
    id: 'java',
    family: 'java',
    monacoLanguageIds: ['java'],
    extensions: ['.java'],
    loadWasmUrl: () => import('@vscode/tree-sitter-wasm/wasm/tree-sitter-java.wasm?url'),
    definitionQuery: JAVA_DEFINITIONS
  },
  {
    id: 'cpp',
    family: 'cpp',
    monacoLanguageIds: ['c', 'cpp'],
    extensions: ['.c', '.h', '.cc', '.cpp', '.cxx', '.hh', '.hpp', '.hxx'],
    loadWasmUrl: () => import('@vscode/tree-sitter-wasm/wasm/tree-sitter-cpp.wasm?url'),
    definitionQuery: CPP_DEFINITIONS
  },
  {
    id: 'csharp',
    family: 'csharp',
    monacoLanguageIds: ['csharp'],
    extensions: ['.cs'],
    loadWasmUrl: () => import('@vscode/tree-sitter-wasm/wasm/tree-sitter-c-sharp.wasm?url'),
    definitionQuery: CSHARP_DEFINITIONS
  },
  {
    id: 'ruby',
    family: 'ruby',
    monacoLanguageIds: ['ruby'],
    extensions: ['.rb', '.rake', '.gemspec'],
    loadWasmUrl: () => import('@vscode/tree-sitter-wasm/wasm/tree-sitter-ruby.wasm?url'),
    definitionQuery: RUBY_DEFINITIONS
  },
  {
    id: 'php',
    family: 'php',
    monacoLanguageIds: ['php'],
    extensions: ['.php', '.phtml'],
    loadWasmUrl: () => import('@vscode/tree-sitter-wasm/wasm/tree-sitter-php.wasm?url'),
    definitionQuery: PHP_DEFINITIONS
  },
  {
    id: 'bash',
    family: 'bash',
    monacoLanguageIds: ['shell', 'bash'],
    extensions: ['.sh', '.bash', '.zsh'],
    loadWasmUrl: () => import('@vscode/tree-sitter-wasm/wasm/tree-sitter-bash.wasm?url'),
    definitionQuery: BASH_DEFINITIONS
  }
]

const SPEC_BY_ID = new Map<TreeSitterGrammarId, BuiltInGrammarSpec>(
  GRAMMAR_SPECS.map((spec) => [spec.id, spec])
)

const SPEC_BY_EXTENSION = new Map<string, BuiltInGrammarSpec>()
const SPEC_BY_MONACO_ID = new Map<string, BuiltInGrammarSpec>()
for (const spec of GRAMMAR_SPECS) {
  for (const ext of spec.extensions) {
    SPEC_BY_EXTENSION.set(ext, spec)
  }
  for (const languageId of spec.monacoLanguageIds) {
    SPEC_BY_MONACO_ID.set(languageId, spec)
  }
}

// A plugin syntax renames the model to its slot id; providers still find the grammar by extension.
export const SUPPORTED_NAVIGATION_MONACO_LANGUAGES: readonly string[] = [
  ...SPEC_BY_MONACO_ID.keys(),
  ...NAVIGABLE_PLUGIN_SYNTAX_LANGUAGE_IDS
]

export function getGrammarSpec(id: TreeSitterGrammarId): BuiltInGrammarSpec {
  return SPEC_BY_ID.get(id)!
}

let pluginSpecs: readonly PluginGrammarSpec[] = []

export function setPluginGrammarSpecs(specs: readonly PluginGrammarSpec[]): void {
  pluginSpecs = specs
}

export function findPluginGrammarSpec(id: unknown): PluginGrammarSpec | undefined {
  return pluginSpecs.find((spec) => spec.id === id)
}

function matchPluginGrammar(filePath: string): PluginGrammarSpec | null {
  let best: PluginGrammarSpec | null = null
  let bestRank = 0
  for (const spec of pluginSpecs) {
    const rank = pluginFileMatchRank(matchPluginFile(filePath, spec))
    // Same winner as highlighting: the lower id on a tie.
    if (
      rank > bestRank ||
      (rank > 0 && rank === bestRank && best && spec.syntaxId < best.syntaxId)
    ) {
      best = spec
      bestRank = rank
    }
  }
  return best
}

function getFileExtension(filePath: string): string {
  const slash = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'))
  const fileName = slash >= 0 ? filePath.slice(slash + 1) : filePath
  const dot = fileName.lastIndexOf('.')
  return dot > 0 ? fileName.slice(dot).toLowerCase() : ''
}

export function getFamilyIncludePattern(family: LanguageFamilyId): string {
  const plugin = findPluginGrammarSpec(family)
  if (plugin) {
    // Without a pattern the search covers every file, and ranking drops other languages.
    return plugin.filenames.every((name) => /^[\w .+-]+$/.test(name))
      ? [...plugin.extensions.map((ext) => `*${ext}`), ...plugin.filenames].join(',')
      : ''
  }
  const globs: string[] = []
  for (const spec of GRAMMAR_SPECS) {
    if (spec.family !== family) {
      continue
    }
    for (const ext of spec.extensions) {
      globs.push(`*${ext}`)
    }
  }
  return globs.join(',')
}

export function resolveGrammarForFile(
  filePath: string,
  monacoLanguageId?: string
): GrammarSpec | null {
  const ext = getFileExtension(filePath)
  const byExt = ext ? SPEC_BY_EXTENSION.get(ext) : undefined
  if (byExt) {
    return byExt
  }
  const plugin = matchPluginGrammar(filePath)
  if (plugin) {
    return plugin
  }
  if (monacoLanguageId) {
    return SPEC_BY_MONACO_ID.get(monacoLanguageId) ?? null
  }
  return null
}
