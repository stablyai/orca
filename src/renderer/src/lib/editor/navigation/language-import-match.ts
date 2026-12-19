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
import { discoverPythonImportRoots } from './python-workspace-roots'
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
  const relativeImport = findLocalSymbolImport(importText, name, 'python')
  const absoluteImport = findPythonAbsoluteSymbolImport(importText, name)
  return (
    PYTHON_STAR_IMPORT.test(importText) ||
    (relativeImport !== null &&
      !(relativeImport.specifier === '.' && relativeImport.importedName === name)) ||
    (absoluteImport !== null && !absoluteImport.candidates.includes(initRelativePath))
  )
}

export async function findLanguageImportMatch(
  family: LanguageFamilyId,
  worktreePath: string,
  relativePath: string,
  sourceText: string,
  importText: string,
  symbolName: string,
  readFile: DefinitionSearchHost['readFile'],
  cacheScopeKey: string,
  listDir?: DefinitionSearchHost['listDir'],
  discoverPythonRoots = true
): Promise<LanguageImportMatch | null> {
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
    const match = findPythonAbsoluteSymbolImport(importText, symbolName)
    if (!match || !discoverPythonRoots) {
      return match
    }
    const roots = await discoverPythonImportRoots(
      worktreePath,
      { readFile, listDir },
      cacheScopeKey
    )
    return roots.length > 0 ? findPythonAbsoluteSymbolImport(importText, symbolName, roots) : match
  }
  if (family === 'java') {
    return findJavaLocalSymbolImport(sourceText, relativePath, symbolName)
  }
  if (family === 'cpp') {
    return findCppLocalSymbolCandidates(sourceText, relativePath, symbolName)
  }
  return null
}
