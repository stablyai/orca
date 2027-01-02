import {
  findLocalSymbolImport,
  normalizePythonImportText,
  PYTHON_MODULE_SPECIFIER_PATTERN
} from './import-path-resolver'
import type { LanguageFamilyId } from './language-grammar-registry'
import {
  findPhpLocalSymbolImport,
  findRustLocalSymbolImport,
  type LanguageImportMatch
} from './language-import-resolvers'
import {
  findCppLocalSymbolCandidates,
  findJavaLocalSymbolImport,
  findPythonAbsoluteSymbolImport,
  stripPythonTripleQuotedStrings
} from './polyglot-import-resolvers'
import type { DefinitionSearchHost } from './symbol-definition-resolver'

const PYTHON_STAR_IMPORT = new RegExp(
  String.raw`^[^\S\r\n]*from\s+${PYTHON_MODULE_SPECIFIER_PATTERN}\s+import\s+\*`,
  'mu'
)
const BLADE_TEMPLATE_PATH = /\.blade\.php$/i

/**
 * True when a Python package's `__init__.py` may bind `name` to something other than its submodule,
 * through a relative, absolute or star import. `from . import name` and `from <this package> import name`
 * bind the submodule itself.
 */
export function pythonPackageImportsName(
  initContent: string,
  name: string,
  initRelativePath: string,
  moduleImports?: string | null
): boolean {
  const importText = stripPythonTripleQuotedStrings(initContent)
  // A nested import can write to the package through a global declaration.
  const namedImports =
    moduleImports != null && !declaresGlobal(importText, name) ? moduleImports : importText
  return (
    PYTHON_STAR_IMPORT.test(importText) ||
    findPythonNamedBinding(namedImports, name, initRelativePath) === 'reexport'
  )
}

function declaresGlobal(source: string, name: string): boolean {
  if (!source.includes('global')) {
    return false
  }
  for (const match of normalizePythonImportText(source).matchAll(/\bglobal\s+([^;\r\n]+)/g)) {
    if (match[1].split(',').some((item) => item.trim() === name)) {
      return true
    }
  }
  return false
}

/** What an explicit import in a package's `__init__.py` binds `name` to; star imports never count. */
export function findPythonNamedBinding(
  importText: string,
  name: string,
  initRelativePath: string
): 'reexport' | 'submodule' | null {
  const relativeImport = findLocalSymbolImport(importText, name, 'python')
  const absoluteImport = findPythonAbsoluteSymbolImport(importText, name)
  if (!relativeImport && !absoluteImport) {
    return null
  }
  return (relativeImport !== null &&
    !(relativeImport.specifier === '.' && relativeImport.importedName === name)) ||
    (absoluteImport !== null && !absoluteImport.candidates.includes(initRelativePath))
    ? 'reexport'
    : 'submodule'
}

type LanguageImportLookup = {
  family: LanguageFamilyId
  passive?: boolean
  worktreePath: string
  relativePath: string
  sourceText: string
  importText: string
  symbolName: string
  readFile: DefinitionSearchHost['readFile']
  cacheScopeKey: string
}

export async function findLanguageImportMatch({
  family,
  passive,
  worktreePath,
  relativePath,
  sourceText,
  importText,
  symbolName,
  readFile,
  cacheScopeKey
}: LanguageImportLookup): Promise<LanguageImportMatch | null> {
  if (family === 'rust') {
    return findRustLocalSymbolImport(importText, relativePath, symbolName)
  }
  if (family === 'php') {
    // tree-sitter-php reads a Blade template as inline HTML, so its `@php use ...; @endphp` imports exist only in the raw source.
    return findPhpLocalSymbolImport(
      worktreePath,
      relativePath,
      sourceText,
      BLADE_TEMPLATE_PATH.test(relativePath) ? sourceText : importText,
      symbolName,
      readFile,
      cacheScopeKey
    )
  }
  if (family === 'python') {
    return findPythonAbsoluteSymbolImport(importText, symbolName, passive)
  }
  if (family === 'java') {
    return findJavaLocalSymbolImport(sourceText, relativePath, symbolName)
  }
  if (family === 'cpp') {
    return findCppLocalSymbolCandidates(sourceText, relativePath, symbolName)
  }
  return null
}
