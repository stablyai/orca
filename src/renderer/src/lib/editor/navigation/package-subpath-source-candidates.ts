import { buildEcmascriptCandidatesForBase } from './import-candidate-paths'
import {
  loadNearestPackageSubpathImports,
  resolvePackageSubpathCandidates,
  type PackageSubpathMatchResult
} from './package-subpath-imports-resolver'
import type { PackageSubpathMode } from './package-subpath-targets'
import { joinBaseAndTarget, type TsconfigEmitDirs } from './tsconfig-config-dir'
import { loadWorktreeTsconfigPaths } from './tsconfig-paths-resolver'

/** Maps a package target under the emit directories back to its source, as tsc does before trying the target. */
function buildEmittedSourceCandidates(
  targetPath: string,
  emitDirs: TsconfigEmitDirs,
  configDirRel: string
): string[] {
  const { declarationDir, outDir, rootDir = configDirRel } = emitDirs
  if (rootDir === null) {
    return []
  }
  return [declarationDir, outDir].flatMap((emitDir) => {
    if (typeof emitDir !== 'string' || (emitDir && !targetPath.startsWith(`${emitDir}/`))) {
      return []
    }
    const emittedPath = emitDir ? targetPath.slice(emitDir.length + 1) : targetPath
    const sourcePath = emittedPath.replace(/\.d\.([mc]?)ts$/, '.$1js')
    return buildEcmascriptCandidatesForBase(joinBaseAndTarget(rootDir, sourcePath))
  })
}

/** Matches `#...` against the nearest package.json, listing sources ahead of their emitted targets. */
export async function loadPackageSubpathCandidates(
  worktreePath: string,
  currentRelativePath: string,
  specifier: string,
  pathsExist: (filePaths: string[]) => Promise<boolean[]>,
  readFile: (filePath: string) => Promise<{ content: string; isBinary?: boolean } | null>,
  cacheScopeKey: string,
  mode: PackageSubpathMode,
  signal?: AbortSignal
): Promise<PackageSubpathMatchResult | null> {
  const pkgConfig = await loadNearestPackageSubpathImports(
    worktreePath,
    currentRelativePath,
    pathsExist,
    readFile,
    cacheScopeKey,
    mode
  )
  if (!pkgConfig || signal?.aborted) {
    return null
  }
  const match = resolvePackageSubpathCandidates(specifier, pkgConfig)
  if (match.candidates.length === 0) {
    return match
  }
  const { pkgDirRel } = pkgConfig
  const { emitDirs = {} } = await loadWorktreeTsconfigPaths(
    worktreePath,
    readFile,
    cacheScopeKey,
    pkgDirRel
  )
  const sources = match.targetPaths.flatMap((targetPath) =>
    buildEmittedSourceCandidates(targetPath, emitDirs, pkgDirRel)
  )
  return { ...match, candidates: [...new Set([...sources, ...match.candidates])] }
}
