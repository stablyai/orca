import { join } from 'node:path'
import { throwIfSignalAborted } from '#shared/concurrency/abort-signal-reason'
import {
  readAdminRefFile,
  UNRESOLVED_HEAD_REF
} from '#shared/git/worktrees/git-worktree-ref-reader'
import { resolveRuntimePath } from '#shared/file-access/cross-platform-path'
import { annotateWorktreeLocksFromAdmin } from '#shared/git/worktrees/git-worktree-admin'
import type { GitWorktreeInfo } from '#shared/worktree/types'
import { toWslExecutionSpace } from '#shared/file-access/wsl-paths'
import {
  hasUnsupportedRevParsePathFormatEcho,
  isUnsupportedRevParsePathFormatError,
  isUnsupportedWorktreeListZError
} from '#shared/git/worktrees/git-worktree-command-capabilities'
import { withLocalGitCapabilityCacheForExecution } from '../../command-runner/host-routing/git-capability-state'
import { parseWorktreeList } from '#shared/git/worktrees/git-worktree-porcelain-parser'
import { isIncompleteChildOutput } from '#shared/process-streams/bounded-child-output-drain'
import type { GitWorktreeExecOptions } from '../worktree-operation-options'
import {
  WORKTREE_LIST_TIMEOUT_MS,
  getErrorCode,
  gitExecOptions
} from '../worktree-operation-options'
import {
  areWorktreePathsEqual,
  resolveRevParsePath,
  translateWorktreePath
} from './worktree-path-comparison'
import { withCheckoutIds } from './checkout-id'
import { annotatePrunableByExistence } from './worktree-prunable-probe'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import {
  listWorktreesFromRecordsWhileDistroStopped,
  rememberListedPrunableWorktrees
} from './worktree-list-from-records'
import type { GitExecOptions } from '../../command-runner/git-exec-options'
import { throwIfWslStopTripped } from '../../../wsl/filesystem/wsl-stop-tripwire-scope'

type RepoLocation = { topLevel: string; commonDir: string; gitDir: string }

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

export async function readWorktreeAdminHead(
  adminDir: string,
  options: GitWorktreeExecOptions
): Promise<string | undefined> {
  const head = await readAdminRefFile(join(adminDir, 'HEAD'), options.signal)
  if (head.kind === 'missing' && !head.directory) {
    return undefined
  }
  if (head.kind === 'missing' || (head.kind === 'unresolved' && !head.invalidEncoding)) {
    throw new Error('Cannot verify the registered worktree HEAD.')
  }
  if (head.kind === 'value' && head.value !== UNRESOLVED_HEAD_REF) {
    return head.value
  }
  // Ask Git about reftable placeholders and non-UTF-8 branch names, even after the checkout vanishes.
  const execOptions = gitExecOptions(adminDir, options)
  try {
    const { stdout } = await gitExecFileAsync(
      ['--git-dir=.', 'symbolic-ref', '--quiet', 'HEAD'],
      execOptions
    )
    return `ref: ${stdout.replace(/\r?\n$/, '')}`
  } catch (error) {
    throwIfSignalAborted(options.signal)
    if (getErrorCode(error) !== '1') {
      throw error
    }
  }
  return (
    await gitExecFileAsync(['--git-dir=.', 'rev-parse', '--verify', 'HEAD'], execOptions)
  ).stdout.trim()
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
    return stdout.replace(/\r?\n$/, '') || undefined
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

  // Git strips a trailing /.git from commonDir in `worktree list` and ignores core.worktree (#30726).
  const matchesCommonDir =
    areWorktreePathsEqual(mainWorktree.path, location.commonDir) ||
    areWorktreePathsEqual(resolveRuntimePath(mainWorktree.path, '.git'), location.commonDir)
  if (!matchesCommonDir || areWorktreePathsEqual(mainWorktree.path, location.topLevel)) {
    return worktrees
  }
  // A linked caller's toplevel is its own folder; using it would duplicate the main row.
  if (!areWorktreePathsEqual(location.gitDir, location.commonDir)) {
    return worktrees
  }

  const normalized = [...worktrees]
  normalized[mainIndex] = { ...mainWorktree, path: location.topLevel }
  return normalized
}

/** Removal deletes files between listings, so one held pipe must not strand it; fresh pipes can still reach EOF. */
async function readWorktreeListOutput(args: string[], options: GitExecOptions): Promise<string> {
  try {
    return (await gitExecFileAsync(args, options)).stdout
  } catch (error) {
    if (!isIncompleteChildOutput(error) || options.signal?.aborted) {
      throw error
    }
    return (await gitExecFileAsync(args, options)).stdout
  }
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
          const stdout = await readWorktreeListOutput(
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
          const stdout = await readWorktreeListOutput(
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
  const startedAt = performance.now()
  const recorded =
    options.keepDistrosStopped && process.platform === 'win32'
      ? await listWorktreesFromRecordsWhileDistroStopped(repoPath, options)
      : null
  if (recorded) {
    return withCheckoutIds(
      repoPath,
      await normalizeMainWorktreePath(repoPath, recorded, options),
      options,
      startedAt
    )
  }
  const listed = await readWorktreeList(repoPath, options)
  rememberListedPrunableWorktrees(repoPath, listed)
  const translated = listed.map((worktree) => {
    const translatedPath = translateWorktreePath(worktree.path, repoPath, options)
    return translatedPath === worktree.path ? worktree : { ...worktree, path: translatedPath }
  })
  return withCheckoutIds(repoPath, translated, options, startedAt)
}
