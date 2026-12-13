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

/**
 * True when a Python package's `__init__.py` may bind `name` to something other than its submodule,
 * through a relative, absolute or star import. `from . import name` binds the submodule itself.
 */
export function pythonPackageImportsName(initContent: string, name: string): boolean {
  const importText = stripPythonTripleQuotedStrings(initContent)
  const relativeImport = findLocalSymbolImport(importText, name, 'python')
  return (
    PYTHON_STAR_IMPORT.test(importText) ||
    (relativeImport !== null &&
      !(relativeImport.specifier === '.' && relativeImport.importedName === name)) ||
    findPythonAbsoluteSymbolImport(importText, name) !== null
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
  cacheScopeKey: string
): Promise<LanguageImportMatch | null> {
  if (family === 'rust') {
    return findRustLocalSymbolImport(sourceText, relativePath, symbolName)
  }
  if (family === 'php') {
    return findPhpLocalSymbolImport(
      worktreePath,
      relativePath,
      sourceText,
      symbolName,
      readFile,
      cacheScopeKey
    )
  }
  if (family === 'python') {
    return findPythonAbsoluteSymbolImport(importText, symbolName)
  }
  if (family === 'java') {
    return findJavaLocalSymbolImport(sourceText, relativePath, symbolName)
  }
  if (family === 'cpp') {
    return findCppLocalSymbolCandidates(sourceText, relativePath, symbolName)
  }
  return null
}
