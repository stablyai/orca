import { annotateWorktreeLocksFromAdmin } from '../../../../shared/git/worktrees/git-worktree-admin'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import { toWslExecutionSpace } from '../../../../shared/file-access/wsl-paths'
import {
  hasUnsupportedRevParsePathFormatEcho,
  isUnsupportedRevParsePathFormatError,
  isUnsupportedWorktreeListZError
} from '../../../../shared/git/worktrees/git-worktree-command-capabilities'
import { withLocalGitCapabilityCacheForExecution } from '../../command-runner/host-routing/git-capability-state'
import { parseWorktreeList } from '../../../../shared/git/worktrees/git-worktree-porcelain-parser'
import type { GitWorktreeExecOptions } from '../worktree-operation-options'
import { WORKTREE_LIST_TIMEOUT_MS, gitExecOptions } from '../worktree-operation-options'
import {
  areWorktreePathsEqual,
  canonicalWorktreePath,
  isWorktreePathForCommonDir,
  resolveRevParsePath,
  translateWorktreePath
} from './worktree-path-comparison'
import { annotatePrunableByExistence } from './worktree-prunable-probe'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { throwIfWslStopTripped } from '../../../wsl/filesystem/wsl-stop-tripwire-scope'

type RepoLocation = { topLevel: string; commonDir: string; gitDir: string }

const MAX_LEGACY_SEPARATE_GIT_DIR_PATHS = 256
const legacySeparateGitDirMainPaths = new Map<string, string>()

function rememberLegacySeparateGitDirMainPath(checkoutPath: string, legacyStorePath: string): void {
  const key = canonicalWorktreePath(checkoutPath)
  if (legacySeparateGitDirMainPaths.get(key) === legacyStorePath) {
    return
  }
  if (legacySeparateGitDirMainPaths.size >= MAX_LEGACY_SEPARATE_GIT_DIR_PATHS) {
    const oldest = legacySeparateGitDirMainPaths.keys().next().value
    if (oldest !== undefined) {
      legacySeparateGitDirMainPaths.delete(oldest)
    }
  }
  legacySeparateGitDirMainPaths.set(key, legacyStorePath)
}

/** Legacy `<store>` main-row path for a checkout normalized from folded `/.git`, if observed. */
export function getLegacySeparateGitDirMainPath(checkoutPath: string): string | undefined {
  if (legacySeparateGitDirMainPaths.size === 0) {
    return undefined
  }
  return legacySeparateGitDirMainPaths.get(canonicalWorktreePath(checkoutPath))
}

function parseRepoLocation(repoPath: string, output: string): RepoLocation | undefined {
  // Older Git echoes unknown flags with exit 0; keep the last three path lines and preserve edge spaces.
  const lines = output
    .split('\n')
    .map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line))
    .filter((line) => line.length > 0 && !line.startsWith('-'))
  if (lines.length < 3) {
    return undefined
  }
  const [topLevel, commonDir, gitDir] = lines.slice(-3)
  return {
    topLevel: resolveRevParsePath(repoPath, topLevel),
    commonDir: resolveRevParsePath(repoPath, commonDir),
    gitDir: resolveRevParsePath(repoPath, gitDir)
  }
}

export async function readRepoLocation(
  repoPath: string,
  resolveBasePath: string,
  options: GitWorktreeExecOptions = {}
): Promise<RepoLocation | undefined> {
  try {
    return await withLocalGitCapabilityCacheForExecution(
      { cwd: repoPath, wslDistro: options.wslDistro, signal: options.signal },
      (capabilities) =>
        capabilities.runWithFallback(
          'rev-parse-path-format',
          async () => {
            const { stdout } = await gitExecFileAsync(
              [
                'rev-parse',
                '--path-format=absolute',
                '--show-toplevel',
                '--git-common-dir',
                '--git-dir'
              ],
              gitExecOptions(repoPath, options)
            )
            if (hasUnsupportedRevParsePathFormatEcho(stdout)) {
              // Cache the unsupported-option signal even when parsing recovers.
              capabilities.rememberUnsupported('rev-parse-path-format')
            }
            return parseRepoLocation(resolveBasePath, stdout)
          },
          async () => {
            const { stdout } = await gitExecFileAsync(
              ['rev-parse', '--show-toplevel', '--git-common-dir', '--git-dir'],
              gitExecOptions(repoPath, options)
            )
            return parseRepoLocation(resolveBasePath, stdout)
          },
          isUnsupportedRevParsePathFormatError
        )
    )
  } catch {
    return undefined
  }
}

/** Bare repos reject --show-toplevel; resolve older Git's relative common dir in Git execution space. */
export async function readRepoCommonDirFromGit(
  repoPath: string,
  options: GitWorktreeExecOptions = {}
): Promise<string | undefined> {
  const resolveBasePath = toWslExecutionSpace(repoPath)
  const readCommonDir = (stdout: string): string | undefined => {
    const commonDir = stdout
      .split('\n')
      .map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line))
      .findLast((line) => line.length > 0 && !line.startsWith('-'))
    return commonDir ? resolveRevParsePath(resolveBasePath, commonDir) : undefined
  }
  try {
    return await withLocalGitCapabilityCacheForExecution(
      { cwd: repoPath, wslDistro: options.wslDistro, signal: options.signal },
      (capabilities) =>
        capabilities.runWithFallback(
          'rev-parse-path-format',
          async () => {
            const { stdout } = await gitExecFileAsync(
              ['rev-parse', '--path-format=absolute', '--git-common-dir'],
              gitExecOptions(repoPath, options)
            )
            if (hasUnsupportedRevParsePathFormatEcho(stdout)) {
              capabilities.rememberUnsupported('rev-parse-path-format')
            }
            return readCommonDir(stdout)
          },
          async () => {
            const { stdout } = await gitExecFileAsync(
              ['rev-parse', '--git-common-dir'],
              gitExecOptions(repoPath, options)
            )
            return readCommonDir(stdout)
          },
          isUnsupportedRevParsePathFormatError
        )
    )
  } catch {
    return undefined
  }
}

/** Detached HEAD returns undefined. */
export async function readCheckedOutBranchRef(
  worktreePath: string,
  options: GitWorktreeExecOptions = {}
): Promise<string | undefined> {
  try {
    const { stdout } = await gitExecFileAsync(
      ['symbolic-ref', '--quiet', 'HEAD'],
      gitExecOptions(worktreePath, options)
    )
    return stdout.trim() || undefined
  } catch {
    return undefined
  }
}

export async function readWorktreeHeadOid(
  worktreePath: string,
  options: GitWorktreeExecOptions = {}
): Promise<string> {
  try {
    const { stdout } = await gitExecFileAsync(
      ['rev-parse', 'HEAD'],
      gitExecOptions(worktreePath, options)
    )
    return stdout.trim()
  } catch {
    return ''
  }
}

async function normalizeMainWorktreePath(
  repoPath: string,
  worktrees: GitWorktreeInfo[],
  options: GitWorktreeExecOptions = {}
): Promise<GitWorktreeInfo[]> {
  const mainIndex = worktrees.findIndex((worktree) => worktree.isMainWorktree)
  const mainWorktree = worktrees[mainIndex]
  // Compare WSL output and repo paths in the same execution space to avoid a needless rev-parse.
  const comparablePath = toWslExecutionSpace(repoPath)
  if (!mainWorktree || areWorktreePathsEqual(mainWorktree.path, comparablePath)) {
    return worktrees
  }

  const location = await readRepoLocation(repoPath, comparablePath, options)
  if (!location) {
    return worktrees
  }

  // Only separate-git-dir/submodule main rows need their common-dir path replaced with the toplevel.
  // Git folds a trailing `/.git` off separate-git-dir main rows, so accept the folded parent too.
  if (!isWorktreePathForCommonDir(mainWorktree.path, location.commonDir)) {
    return worktrees
  }
  // A linked caller's toplevel is its own folder; using it would duplicate the main row.
  if (!areWorktreePathsEqual(location.gitDir, location.commonDir)) {
    return worktrees
  }
  if (areWorktreePathsEqual(mainWorktree.path, location.topLevel)) {
    return worktrees
  }

  if (!areWorktreePathsEqual(mainWorktree.path, location.commonDir)) {
    rememberLegacySeparateGitDirMainPath(location.topLevel, mainWorktree.path)
  }
  const normalized = [...worktrees]
  normalized[mainIndex] = { ...mainWorktree, path: location.topLevel }
  return normalized
}

export async function readWorktreeList(
  repoPath: string,
  options: GitWorktreeExecOptions = {}
): Promise<GitWorktreeInfo[]> {
  const execOptions = {
    cwd: repoPath,
    ...options,
    timeout: options.timeout ?? WORKTREE_LIST_TIMEOUT_MS
  }
  return withLocalGitCapabilityCacheForExecution(
    { cwd: repoPath, wslDistro: options.wslDistro, signal: options.signal },
    (capabilities) =>
      capabilities.runWithFallback(
        'worktree-list-z',
        async () => {
          const { stdout } = await gitExecFileAsync(
            ['worktree', 'list', '--porcelain', '-z'],
            execOptions
          )
          return normalizeMainWorktreePath(
            repoPath,
            parseWorktreeList(stdout, { nulDelimited: true }),
            options
          )
        },
        async () => {
          // Git <2.36 rejects -z, which preserves embedded newlines in paths.
          const { stdout } = await gitExecFileAsync(
            ['worktree', 'list', '--porcelain'],
            execOptions
          )
          const normalized = await normalizeMainWorktreePath(
            repoPath,
            parseWorktreeList(stdout),
            options
          )
          // Git <2.31 omits prunable fields; verify linked paths rather than trusting stale registrations.
          // Each admin read and stat touches a WSL share: a read whose distro stopped since stops.
          return annotatePrunableByExistence(
            await annotateWorktreeLocksFromAdmin(repoPath, normalized, {
              ...options,
              beforeTouch: throwIfWslStopTripped
            }),
            repoPath,
            options
          )
        },
        isUnsupportedWorktreeListZError
      )
  )
}

export async function readTranslatedWorktreeGraph(
  repoPath: string,
  options: GitWorktreeExecOptions = {}
): Promise<GitWorktreeInfo[]> {
  return (await readWorktreeList(repoPath, options)).map((worktree) => {
    const translatedPath = translateWorktreePath(worktree.path, repoPath, options)
    if (worktree.isMainWorktree && translatedPath !== worktree.path) {
      const legacy = getLegacySeparateGitDirMainPath(worktree.path)
      if (legacy) {
        rememberLegacySeparateGitDirMainPath(
          translatedPath,
          translateWorktreePath(legacy, repoPath, options)
        )
      }
    }
    return translatedPath === worktree.path ? worktree : { ...worktree, path: translatedPath }
  })
}
