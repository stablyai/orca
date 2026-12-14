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
import { loadPythonWorkspaceImportRoots } from './python-workspace-roots'
import type { DefinitionSearchHost } from './symbol-definition-resolver'

const PYTHON_STAR_IMPORT = /^[^\S\r\n]*from\s+[.\w]+\s+import\s+\*/m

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
  listDir: DefinitionSearchHost['listDir'],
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
    const workspaceRoots = await loadPythonWorkspaceImportRoots(
      worktreePath,
      readFile,
      listDir,
      cacheScopeKey
    )
    return findPythonAbsoluteSymbolImport(importText, symbolName, workspaceRoots)
  }
  if (family === 'java') {
    return findJavaLocalSymbolImport(sourceText, relativePath, symbolName)
  }
  if (family === 'cpp') {
    return findCppLocalSymbolCandidates(sourceText, relativePath, symbolName)
  }
  return null
}
