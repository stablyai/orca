import type { ResolveDirectImportParams } from './direct-import-definition-resolver'
import {
  isModuleFileExactlyOnDisk,
  joinWorktreePath,
  toModuleStartTarget
} from './import-candidate-paths'
import { pythonPackageImportsName } from './language-import-match'
import type { LanguageImportMatch } from './language-import-resolvers'
import { scanSameFileDefinitions } from './navigation-worker-client'
import type { SymbolDefinitionTarget } from './symbol-definition-resolver'
import { MAX_PARSE_BYTES } from './tree-sitter-runtime'

const PYTHON_PACKAGE_INIT_FILE = '__init__.py'
const PYTHON_STAR_IMPORT_PREFIX = /(^|\n)([^\S\r\n]*from\s+[.\w]+\s+import\s+)\*/g
const MAX_STAR_REEXPORTS_PER_MODULE = 8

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
    if (parentSource !== null) {
      const sites = await params.findDefs('python', parentSource, importedName)
      if (signal?.aborted) {
        return []
      }
      if (sites.length > 0) {
        return sites.map((site) => ({ filePath, relativePath: parentPath, ...site }))
      }
    }
    if (!parentPath.endsWith(`/${PYTHON_PACKAGE_INIT_FILE}`)) {
      return []
    }
    if (parentSource !== null && pythonPackageImportsName(parentSource, importedName, parentPath)) {
      // A star import that lacks the name, or a capped re-export chain, leaves the submodule binding.
      const reexported = followReexport
        ? await followModuleScopeReexport(
            parentPath,
            parentSource,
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
    packageDir = parentPath.slice(0, -PYTHON_PACKAGE_INIT_FILE.length)
  }

  // A submodule fallback binds the module itself, never its same-named contents.
  for (const [index, relativePath] of submoduleCandidates.entries()) {
    const filePath = paths[candidates.length + index]
    if (
      !exists[candidates.length + index] ||
      (packageDir && !relativePath.startsWith(packageDir))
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

async function followModuleScopeReexport(
  initRelativePath: string,
  initContent: string,
  importedName: string,
  params: ResolveDirectImportParams,
  followReexport: FollowReexport
): Promise<SymbolDefinitionTarget[]> {
  const follow = (importStatementsText: string) =>
    followReexport({
      ...params,
      relativePath: initRelativePath,
      sourceText: initContent,
      symbolName: importedName,
      importStatementsText,
      reexportAtCursor: null
    })
  const { importStatementsText } = await scanSameFileDefinitions(
    'python',
    initContent,
    importedName,
    1,
    1,
    { moduleScopeImportsOnly: true }
  )
  // Without a module-scope import list, the full-source scan could follow a function-local import.
  if (params.signal?.aborted) {
    return []
  }
  if (
    importStatementsText !== null &&
    pythonPackageImportsName(importStatementsText, importedName, initRelativePath)
  ) {
    return follow(importStatementsText)
  }
  const starScan = await scanSameFileDefinitions('python', initContent, '*', 1, 1, {
    moduleScopeImportsOnly: true
  })
  if (params.signal?.aborted || starScan.importStatementsText === null) {
    return []
  }
  const starPrefixes = Array.from(
    starScan.importStatementsText.matchAll(PYTHON_STAR_IMPORT_PREFIX),
    (match) => match[2]
  )
  const firstStar = Math.max(0, starPrefixes.length - MAX_STAR_REEXPORTS_PER_MODULE)
  // Later star imports override earlier bindings, so probe them last-first.
  for (let index = starPrefixes.length - 1; index >= firstStar; index -= 1) {
    const reexported = await follow(`${starPrefixes[index]}${importedName}`)
    if (params.signal?.aborted || reexported.length > 0) {
      return reexported
    }
  }
  return []
}
