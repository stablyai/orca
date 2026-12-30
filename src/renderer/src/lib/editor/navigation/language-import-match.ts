import { findLocalSymbolImport } from './import-path-resolver'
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

const PYTHON_STAR_IMPORT = /^[^\S\r\n]*from\s+[.\w]+\s+import\s+\*/m
const BLADE_TEMPLATE_PATH = /\.blade\.php$/i

/**
 * True when a Python package's `__init__.py` may bind `name` to something other than its submodule,
 * through a relative, absolute or star import. `from . import name` and `from <this package> import name`
 * bind the submodule itself.
 */
export function pythonPackageImportsName(
  initContent: string,
  name: string,
  initRelativePath: string
): boolean {
  const importText = stripPythonTripleQuotedStrings(initContent)
  return (
    PYTHON_STAR_IMPORT.test(importText) ||
    findPythonNamedBinding(importText, name, initRelativePath) === 'reexport'
  )
}

/** What an explicit import in a package's `__init__.py` binds `name` to; star imports never count. */
export function findPythonNamedBinding(
  importText: string,
  name: string,
  initRelativePath: string
): 'reexport' | 'submodule' | null {
  const relativeImport = findLocalSymbolImport(importText, name, 'python')
  const absoluteImport = findPythonAbsoluteSymbolImport(importText, name, {
    currentRelativePath: initRelativePath,
    matchedRootsOnly: true
  })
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
    return findPythonAbsoluteSymbolImport(importText, symbolName, {
      currentRelativePath: relativePath
    })
  }
  if (family === 'java') {
    return findJavaLocalSymbolImport(sourceText, relativePath, symbolName)
  }
  if (family === 'cpp') {
    return findCppLocalSymbolCandidates(sourceText, relativePath, symbolName)
  }
  return null
}
