export type TreeSitterGrammarId =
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

export type LanguageFamilyId =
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
  monacoLanguageIds: readonly string[]
  extensions: readonly string[]
  loadWasmUrl: () => Promise<{ default: string }>
  /** `@name` captures definition names; `@import` captures real import statements. */
  definitionQuery: string
}

const TS_COMMON_DEFINITIONS = `
  (function_declaration name: (identifier) @name)
  (generator_function_declaration name: (identifier) @name)
  (class_declaration name: (type_identifier) @name)
  (abstract_class_declaration name: (type_identifier) @name)
  (interface_declaration name: (type_identifier) @name)
  (type_alias_declaration name: (type_identifier) @name)
  (enum_declaration name: (identifier) @name)
  (internal_module name: (identifier) @name)
  (method_definition name: (property_identifier) @name)
  (abstract_method_signature name: (property_identifier) @name)
  (public_field_definition name: (property_identifier) @name)
  (variable_declarator name: (identifier) @name)
  (variable_declarator name: (object_pattern (shorthand_property_identifier_pattern) @name))
  (variable_declarator name: (object_pattern (pair_pattern value: (identifier) @name)))
  (variable_declarator name: (object_pattern (rest_pattern (identifier) @name)))
  (variable_declarator name: (object_pattern (object_assignment_pattern left: (shorthand_property_identifier_pattern) @name)))
  (variable_declarator name: (array_pattern (identifier) @name))
  (variable_declarator name: (array_pattern (rest_pattern (identifier) @name)))
  (variable_declarator name: (array_pattern (assignment_pattern left: (identifier) @name)))
  (ambient_declaration (function_signature name: (identifier) @name))
  (import_statement) @import
`

const JS_DEFINITIONS = `
  (function_declaration name: (identifier) @name)
  (generator_function_declaration name: (identifier) @name)
  (class_declaration name: (identifier) @name)
  (method_definition name: (property_identifier) @name)
  (field_definition property: (property_identifier) @name)
  (variable_declarator name: (identifier) @name)
  (variable_declarator name: (object_pattern (shorthand_property_identifier_pattern) @name))
  (variable_declarator name: (object_pattern (pair_pattern value: (identifier) @name)))
  (variable_declarator name: (object_pattern (rest_pattern (identifier) @name)))
  (variable_declarator name: (object_pattern (object_assignment_pattern left: (shorthand_property_identifier_pattern) @name)))
  (variable_declarator name: (array_pattern (identifier) @name))
  (variable_declarator name: (array_pattern (rest_pattern (identifier) @name)))
  (variable_declarator name: (array_pattern (assignment_pattern left: (identifier) @name)))
  (import_statement) @import
`

const PYTHON_DEFINITIONS = `
  (function_definition name: (identifier) @name)
  (class_definition name: (identifier) @name)
  (module (expression_statement (assignment left: (identifier) @name)))
  (import_statement) @import (import_from_statement) @import
`

const GO_DEFINITIONS = `
  (function_declaration name: (identifier) @name)
  (method_declaration name: (field_identifier) @name)
  (method_elem name: (field_identifier) @name)
  (type_spec name: (type_identifier) @name)
  (type_alias name: (type_identifier) @name)
  (const_spec name: (identifier) @name)
  (var_spec name: (identifier) @name)
`

const RUST_DEFINITIONS = `
  (function_item name: (identifier) @name)
  (function_signature_item name: (identifier) @name)
  (struct_item name: (type_identifier) @name)
  (enum_item name: (type_identifier) @name)
  (trait_item name: (type_identifier) @name)
  (type_item name: (type_identifier) @name)
  (mod_item name: (identifier) @name)
  (const_item name: (identifier) @name)
  (static_item name: (identifier) @name)
  (macro_definition name: (identifier) @name)
`

const JAVA_DEFINITIONS = `
  (class_declaration name: (identifier) @name)
  (interface_declaration name: (identifier) @name)
  (enum_declaration name: (identifier) @name)
  (record_declaration name: (identifier) @name)
  (annotation_type_declaration name: (identifier) @name)
  (method_declaration name: (identifier) @name)
  (constructor_declaration name: (identifier) @name)
  (field_declaration declarator: (variable_declarator name: (identifier) @name))
`

const CPP_DEFINITIONS = `
  (function_declarator declarator: (identifier) @name)
  (function_declarator declarator: (field_identifier) @name)
  (function_declarator declarator: (qualified_identifier name: (identifier) @name))
  (class_specifier name: (type_identifier) @name)
  (struct_specifier name: (type_identifier) @name)
  (enum_specifier name: (type_identifier) @name)
  (type_definition declarator: (type_identifier) @name)
  (alias_declaration name: (type_identifier) @name)
  (namespace_definition name: (namespace_identifier) @name)
  (preproc_def name: (identifier) @name)
  (preproc_function_def name: (identifier) @name)
`

const CSHARP_DEFINITIONS = `
  (class_declaration name: (identifier) @name)
  (struct_declaration name: (identifier) @name)
  (interface_declaration name: (identifier) @name)
  (enum_declaration name: (identifier) @name)
  (record_declaration name: (identifier) @name)
  (delegate_declaration name: (identifier) @name)
  (method_declaration name: (identifier) @name)
  (property_declaration name: (identifier) @name)
  (constructor_declaration name: (identifier) @name)
  (field_declaration (variable_declaration (variable_declarator name: (identifier) @name)))
`

const RUBY_DEFINITIONS = `
  (method name: (identifier) @name)
  (singleton_method name: (identifier) @name)
  (class name: (constant) @name)
  (module name: (constant) @name)
  (assignment left: (constant) @name)
`

const PHP_DEFINITIONS = `
  (function_definition name: (name) @name)
  (method_declaration name: (name) @name)
  (class_declaration name: (name) @name)
  (interface_declaration name: (name) @name)
  (trait_declaration name: (name) @name)
  (enum_declaration name: (name) @name)
  (const_element (name) @name)
`

const BASH_DEFINITIONS = `
  (function_definition name: (word) @name)
`

export const GRAMMAR_SPECS: readonly GrammarSpec[] = [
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

const SPEC_BY_ID = new Map<TreeSitterGrammarId, GrammarSpec>(
  GRAMMAR_SPECS.map((spec) => [spec.id, spec])
)

const SPEC_BY_EXTENSION = new Map<string, GrammarSpec>()
const SPEC_BY_MONACO_ID = new Map<string, GrammarSpec>()
for (const spec of GRAMMAR_SPECS) {
  for (const ext of spec.extensions) {
    SPEC_BY_EXTENSION.set(ext, spec)
  }
  for (const languageId of spec.monacoLanguageIds) {
    SPEC_BY_MONACO_ID.set(languageId, spec)
  }
}

export const SUPPORTED_NAVIGATION_MONACO_LANGUAGES: readonly string[] = Array.from(
  SPEC_BY_MONACO_ID.keys()
)

export function getGrammarSpec(id: TreeSitterGrammarId): GrammarSpec {
  return SPEC_BY_ID.get(id)!
}

export function getFileExtension(filePath: string): string {
  const slash = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'))
  const fileName = slash >= 0 ? filePath.slice(slash + 1) : filePath
  const dot = fileName.lastIndexOf('.')
  return dot > 0 ? fileName.slice(dot).toLowerCase() : ''
}

export function getFamilyIncludePattern(family: LanguageFamilyId): string {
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
  if (monacoLanguageId) {
    return SPEC_BY_MONACO_ID.get(monacoLanguageId) ?? null
  }
  return null
}
