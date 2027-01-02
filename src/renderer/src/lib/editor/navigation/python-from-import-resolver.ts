import type { ResolveDirectImportParams } from './direct-import-definition-resolver'
import {
  isModuleFileExactlyOnDisk,
  joinWorktreePath,
  PYTHON_PACKAGE_INIT_PATH,
  toModuleStartTarget
} from './import-candidate-paths'
import { findPythonNamedBinding, pythonPackageImportsName } from './language-import-match'
import type { LanguageImportMatch } from './language-import-resolvers'
import { scanSameFileDefinitions } from './navigation-worker-client'
import { withLineContent } from './parsed-source-lines'
import { stripPythonTripleQuotedStrings } from './polyglot-import-resolvers'
import { resolvePythonStarReexport } from './python-star-reexport-resolver'
import type { SymbolDefinitionTarget } from './symbol-definition-resolver'
import { MAX_PARSE_BYTES } from './tree-sitter-runtime'

type PythonFromImportMatch = Pick<LanguageImportMatch, 'candidates' | 'importedName'> & {
  pythonSubmoduleCandidates: string[]
}

type FollowReexport = (params: ResolveDirectImportParams) => Promise<SymbolDefinitionTarget[]>

export async function resolvePythonFromImport(
  {
    candidates,
    importedName,
    pythonSubmoduleCandidates: submoduleCandidates
  }: PythonFromImportMatch,
  params: ResolveDirectImportParams,
  followReexport: FollowReexport | null
): Promise<SymbolDefinitionTarget[]> {
  const { host, signal, worktreePath } = params
  const paths = [...candidates, ...submoduleCandidates].map((rel) =>
    joinWorktreePath(worktreePath, rel)
  )
  const exists = await host.pathsExist(paths).catch(() => [])
  if (signal?.aborted) {
    return []
  }

  const parentIndex = candidates.findIndex((_, index) => exists[index])
  const parentPath = candidates[parentIndex]
  // A stub at one root must not hide an existing namespace package's source submodule.
  const stubParent = parentPath?.endsWith('.pyi')
  if (stubParent) {
    const source = await findSubmodule('source')
    if (source.length || signal?.aborted) {
      return source
    }
  }
  let packageDir: string | undefined
  if (parentPath) {
    const filePath = paths[parentIndex]
    const data = await host.readFile(filePath).catch(() => null)
    if (signal?.aborted) {
      return []
    }
    // An unparsable __init__.py hides its defs and re-exports, not the package's submodules.
    const parentSource =
      data && !data.isBinary && data.content.length <= MAX_PARSE_BYTES ? data.content : null
    let importStatementsText: string | null = null
    if (parentSource !== null) {
      const scan = await scanSameFileDefinitions('python', parentSource, importedName, 1, 1, {
        moduleScopeOnly: true
      })
      if (signal?.aborted) {
        return []
      }
      importStatementsText = scan.importStatementsText
      const sites = withLineContent(scan.sites, parentSource)
      if (sites.length > 0) {
        return sites.map((site) => ({ filePath, relativePath: parentPath, ...site }))
      }
    }
    if (!PYTHON_PACKAGE_INIT_PATH.test(parentPath)) {
      return []
    }
    if (parentSource !== null && pythonPackageImportsName(parentSource, importedName, parentPath)) {
      // Hover cannot follow an explicit re-export, which may hide the submodule.
      if (
        params.passive &&
        findPythonNamedBinding(
          stripPythonTripleQuotedStrings(parentSource),
          importedName,
          parentPath
        ) === 'reexport'
      ) {
        return []
      }
      // A star import that lacks the name, or a capped re-export chain, leaves the submodule binding.
      const reexported = followReexport
        ? await followModuleScopeReexport(
            parentPath,
            parentSource,
            importStatementsText,
            importedName,
            params,
            followReexport
          )
        : []
      if (signal?.aborted) {
        return []
      }
      if (reexported.length > 0) {
        return reexported
      }
    }
    packageDir = parentPath.slice(0, parentPath.lastIndexOf('/') + 1)
  }

  return findSubmodule(stubParent ? 'stub' : 'all', packageDir)

  async function findSubmodule(
    kind: 'source' | 'stub' | 'all',
    directory?: string
  ): Promise<SymbolDefinitionTarget[]> {
    // A submodule fallback binds the module itself, never its same-named contents.
    for (const [index, relativePath] of submoduleCandidates.entries()) {
      const filePath = paths[candidates.length + index]
      if (
        !exists[candidates.length + index] ||
        (kind === 'source' && !relativePath.endsWith('.py')) ||
        (kind === 'stub' && !relativePath.endsWith('.pyi')) ||
        (directory && !relativePath.startsWith(directory))
      ) {
        continue
      }
      // CPython imports are case-sensitive, so a case-insensitive alias (`Sub.py` for `sub.py`) is not the submodule.
      const exact = await isModuleFileExactlyOnDisk(
        'python',
        worktreePath,
        relativePath,
        host.listDir
      )
      if (signal?.aborted) {
        return []
      }
      if (exact) {
        return [toModuleStartTarget({ filePath, relativePath })]
      }
    }
    return []
  }
}

async function followModuleScopeReexport(
  initRelativePath: string,
  initContent: string,
  importStatementsText: string | null,
  importedName: string,
  params: ResolveDirectImportParams,
  followReexport: FollowReexport
): Promise<SymbolDefinitionTarget[]> {
  const init = {
    filePath: joinWorktreePath(params.worktreePath, initRelativePath),
    relativePath: initRelativePath,
    content: initContent
  }
  const binding =
    importStatementsText &&
    findPythonNamedBinding(importStatementsText, importedName, initRelativePath)
  if (!binding) {
    return resolvePythonStarReexport(init, importedName, params, followReexport)
  }
  return binding === 'submodule'
    ? []
    : followReexport({
        ...params,
        relativePath: initRelativePath,
        sourceText: initContent,
        symbolName: importedName,
        importStatementsText,
        reexportAtCursor: null
      })
}
