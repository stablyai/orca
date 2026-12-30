import type { ResolveDirectImportParams } from './direct-import-definition-resolver'
import {
  isModuleFileExactlyOnDisk,
  joinWorktreePath,
  probePathsExistChunked,
  toModuleStartTarget
} from './import-candidate-paths'
import {
  findLocalSymbolImport,
  MAX_PASSIVE_PROBES,
  type LocalSymbolImport,
  type resolveImportTargetPath
} from './import-path-resolver'
import { hasPythonStarImport, resolvePythonNamedBinding } from './language-import-match'
import type { LanguageImportMatch } from './language-import-resolvers'
import { scanSameFileDefinitions } from './navigation-worker-client'
import { stripPythonTripleQuotedStrings } from './polyglot-import-resolvers'
import { resolvePythonStarReexport } from './python-star-reexport-resolver'
import type { SymbolDefinitionTarget } from './symbol-definition-resolver'
import { MAX_PARSE_BYTES } from './tree-sitter-runtime'

const PYTHON_PACKAGE_INIT_FILE = '__init__.py'

type PythonFromImportMatch = Pick<LanguageImportMatch, 'candidates' | 'importedName'> & {
  pythonSubmoduleCandidates: string[]
}

type FollowReexport = (params: ResolveDirectImportParams) => Promise<SymbolDefinitionTarget[]>

export type PythonFromImportResolution = {
  targets: SymbolDefinitionTarget[]
  foundExisting: boolean
  probeFailed?: boolean
  probedCandidates: readonly string[]
  probedSubmoduleCandidates: readonly string[]
}

export async function resolvePythonFromImport(
  {
    candidates,
    importedName,
    pythonSubmoduleCandidates: submoduleCandidates
  }: PythonFromImportMatch,
  params: ResolveDirectImportParams,
  followReexport: FollowReexport | null
): Promise<PythonFromImportResolution> {
  const { host, signal, worktreePath } = params
  const halfPassive = MAX_PASSIVE_PROBES / 2
  const activeCandidates = params.passive ? candidates.slice(0, halfPassive) : candidates
  const activeSubmodules = params.passive
    ? submoduleCandidates.slice(0, halfPassive)
    : submoduleCandidates
  const probed = {
    probedCandidates: activeCandidates,
    probedSubmoduleCandidates: activeSubmodules
  }
  const paths = [...activeCandidates, ...activeSubmodules].map((rel) =>
    joinWorktreePath(worktreePath, rel)
  )
  const exists = await probePathsExistChunked(paths, host.pathsExist, signal)
  if (signal?.aborted) {
    return { targets: [], foundExisting: false, ...probed }
  }
  if (!exists) {
    return { targets: [], foundExisting: false, probeFailed: true, ...probed }
  }

  const parentIndex = activeCandidates.findIndex((_, index) => exists[index])
  const parentPath = activeCandidates[parentIndex]
  const foundExisting = parentPath !== undefined
  let packageDir: string | undefined
  if (parentPath) {
    const filePath = paths[parentIndex]
    const data = await host.readFile(filePath).catch(() => null)
    if (signal?.aborted) {
      return { targets: [], foundExisting, ...probed }
    }
    // An unparsable __init__.py hides its defs and re-exports, not the package's submodules.
    const parentSource =
      data && !data.isBinary && data.content.length <= MAX_PARSE_BYTES ? data.content : null
    if (parentSource !== null) {
      const sites = await params.findDefs('python', parentSource, importedName)
      if (signal?.aborted) {
        return { targets: [], foundExisting, ...probed }
      }
      if (sites.length > 0) {
        return {
          targets: sites.map((site) => ({ filePath, relativePath: parentPath, ...site })),
          foundExisting,
          ...probed
        }
      }
    }
    if (!parentPath.endsWith(`/${PYTHON_PACKAGE_INIT_FILE}`)) {
      return { targets: [], foundExisting, ...probed }
    }
    if (parentSource !== null) {
      const parentImportText = stripPythonTripleQuotedStrings(parentSource)
      const binding = await resolvePythonNamedBinding(parentImportText, importedName, parentPath, {
        worktreePath,
        pathsExist: host.pathsExist,
        signal
      })
      if (signal?.aborted) {
        return { targets: [], foundExisting, ...probed }
      }
      if (binding === 'reexport' || hasPythonStarImport(parentImportText)) {
        // Hover cannot follow an explicit re-export, which may hide the submodule.
        if (params.passive && binding === 'reexport') {
          return { targets: [], foundExisting, ...probed }
        }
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
          return { targets: [], foundExisting, ...probed }
        }
        if (reexported.length > 0) {
          return { targets: reexported, foundExisting, ...probed }
        }
      }
    }
    packageDir = parentPath.slice(0, -PYTHON_PACKAGE_INIT_FILE.length)
  }

  // A submodule fallback binds the module itself, never its same-named contents.
  for (const [index, relativePath] of activeSubmodules.entries()) {
    const filePath = paths[activeCandidates.length + index]
    if (
      !exists[activeCandidates.length + index] ||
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
      return { targets: [], foundExisting, ...probed }
    }
    if (exact) {
      return {
        targets: [toModuleStartTarget({ filePath, relativePath })],
        foundExisting: true,
        ...probed
      }
    }
  }
  return { targets: [], foundExisting, ...probed }
}

type RelativePythonPackageMember = {
  localImport: LocalSymbolImport
  resolvedImport: { filePath: string; relativePath: string } | null
  targetContent: string | null
  resolveFrom: (path: string, specifier: string) => ReturnType<typeof resolveImportTargetPath>
}

export async function resolveRelativePythonPackageMember(
  { localImport, resolvedImport, targetContent, resolveFrom }: RelativePythonPackageMember,
  params: ResolveDirectImportParams,
  followReexport: FollowReexport | null
): Promise<SymbolDefinitionTarget[]> {
  const { host, relativePath, signal, worktreePath } = params
  if (targetContent && resolvedImport) {
    const initImportText = stripPythonTripleQuotedStrings(targetContent)
    const binding = await resolvePythonNamedBinding(
      initImportText,
      localImport.importedName,
      resolvedImport.relativePath,
      { worktreePath, pathsExist: host.pathsExist, signal }
    )
    if (signal?.aborted) {
      return []
    }
    if (binding === 'reexport' || hasPythonStarImport(initImportText)) {
      // Follow module-scope re-exports, skipping renamed relative aliases already checked by `resolvePythonPackageAlias`.
      const relBinding = findLocalSymbolImport(initImportText, localImport.importedName, 'python')
      if (followReexport && (!relBinding || relBinding.importedName === localImport.importedName)) {
        const reexported = await followModuleScopeReexport(
          resolvedImport.relativePath,
          targetContent,
          localImport.importedName,
          params,
          followReexport
        )
        return signal?.aborted ? [] : reexported
      }
      return []
    }
  }
  const subSpecifier = localImport.specifier.endsWith('.')
    ? `${localImport.specifier}${localImport.importedName}`
    : `${localImport.specifier}.${localImport.importedName}`
  const subTarget = await resolveFrom(relativePath, subSpecifier)
  return signal?.aborted || !subTarget ? [] : [toModuleStartTarget(subTarget)]
}

async function followModuleScopeReexport(
  initRelativePath: string,
  initContent: string,
  importedName: string,
  params: ResolveDirectImportParams,
  followReexport: FollowReexport
): Promise<SymbolDefinitionTarget[]> {
  const init = {
    filePath: joinWorktreePath(params.worktreePath, initRelativePath),
    relativePath: initRelativePath,
    content: initContent
  }
  const { importStatementsText } = await scanSameFileDefinitions(
    'python',
    initContent,
    importedName,
    1,
    1,
    { moduleScopeOnly: true }
  )
  if (params.signal?.aborted) {
    return []
  }
  const binding = importStatementsText
    ? await resolvePythonNamedBinding(importStatementsText, importedName, initRelativePath, {
        worktreePath: params.worktreePath,
        pathsExist: params.host.pathsExist,
        signal: params.signal
      })
    : null
  if (params.signal?.aborted) {
    return []
  }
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
