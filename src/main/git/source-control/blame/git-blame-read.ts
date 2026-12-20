import { basename, dirname, join } from 'node:path'
import type { GitBlameResult } from '../../../../shared/git/blame/git-blame-types'
import { parseGitBlameIncremental } from '../../../../shared/git/blame/git-blame-incremental-parser'
import { InFlightPromiseDedupe } from '../../../../shared/concurrency/in-flight-promise-dedupe'
import {
  type GitRuntimeOptions,
  gitReadOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { isMaxBufferOverflowError } from '../../command-runner/process-capture/max-buffer-overflow'
import { readGitBlobAtOidPath } from '../diffs/git-blob-read'
import { readGitCommandFailureStderr } from '../../../../shared/git/commands/git-command-failure-text'
import { GitBlameResultCache } from './git-blame-result-cache'
import { addWslEnvKeys } from '../../../../shared/shell/wsl/wsl-env'
import { realpathAcrossWslDriveMount } from '../../../wsl/filesystem/wsl-unc-drive-fs-path'
import {
  containedRelativePath,
  hostGitPath,
  NON_BARE_PROBE_ARGS,
  readGitEntryDir,
  readNonBareProbe,
  routedGitReadOptions
} from '../nested-repo/resolve-nested-repo-path'

const UNAVAILABLE: GitBlameResult = { kind: 'unavailable' }

// Keyed by commit, so entries never go stale; HEAD moving produces a new key.
const blameCache = new GitBlameResultCache()
const blameReadDedupe = new InFlightPromiseDedupe<GitBlameResult>(180_000)

/**
 * Blame `filePath` as committed at HEAD. Git runs from the file's own directory so it finds the
 * repo that owns the file, which may be a child repo of a folder workspace.
 */
export async function getBlame(
  worktreePath: string,
  filePath: string,
  options: GitRuntimeOptions = {},
  knownHeadOid?: string
): Promise<GitBlameResult> {
  const fileDir = join(worktreePath, dirname(filePath))
  const head = await resolveHead(fileDir, options)
  if (!head) {
    return UNAVAILABLE
  }
  // Unshallowing keeps HEAD but changes blame, so shallowness is part of the baseline identity.
  const baseline = head.shallow ? `${head.oid}+shallow` : head.oid
  const owner = await resolveRepoOwner(worktreePath, head, options)
  if (owner.kind === 'rejected') {
    return UNAVAILABLE
  }
  const { repoSubpath } = owner
  if (baseline === knownHeadOid) {
    return { kind: 'unchanged', repoSubpath }
  }
  const fileName = basename(filePath)
  const repoPath = `${head.prefix}${fileName}`
  const key = `${head.commonDir}\0${baseline}\0${repoPath}`
  const cached = blameCache.get(key)
  if (cached) {
    return withRepoSubpath(cached, repoSubpath)
  }
  const result = await blameReadDedupe.run(key, async () => {
    const result = await readBlame(fileDir, fileName, repoPath, head.oid, options)
    if (result.kind === 'ready') {
      result.headOid = baseline
    }
    if (result.kind !== 'unavailable') {
      blameCache.set(key, result)
    }
    return result
  })
  return withRepoSubpath(result, repoSubpath)
}

// Worktrees sharing a repo share cache entries, but each sees the repo at its own subpath.
function withRepoSubpath(result: GitBlameResult, repoSubpath: string | null): GitBlameResult {
  return result.kind === 'ready' ? { ...result, repoSubpath } : result
}

type RepoOwner = { kind: 'ok'; repoSubpath: string | null } | { kind: 'rejected' }

/**
 * The owning repo's root relative to the worktree, '/'-separated. The root is Git's physical
 * toplevel: Git resolves in-tree symlinks itself, including WSL guest links Windows can't follow
 * over 9P. A null subpath (the commit opens at the root) when the root is outside the worktree or
 * can't be resolved. The selected root is trusted as before, so its `.git` may be a symlink. Any
 * other root is rejected unless its own `.git` entry names the gitdir Git found: a tracked bare
 * repo can fake a worktree via `core.worktree`, which Git < 2.38 allows.
 */
async function resolveRepoOwner(
  worktreePath: string,
  head: { toplevel: string; gitDir: string },
  options: GitRuntimeOptions
): Promise<RepoOwner> {
  const [realRoot, repoRoot] = await Promise.all([
    realpathAcrossWslDriveMount(worktreePath).catch(() => null),
    // Already physical; realpath only matches the root's spelling (case, 8.3 names, drive mounts).
    realpathAcrossWslDriveMount(head.toplevel).catch(() => head.toplevel)
  ])
  const repoSubpath = realRoot === null ? null : await containedRelativePath(realRoot, repoRoot)
  if (repoSubpath === '') {
    return { kind: 'ok', repoSubpath }
  }
  const entryDir = await readGitEntryDir(repoRoot, options)
  if (!entryDir) {
    return { kind: 'rejected' }
  }
  try {
    const [realEntryDir, realGitDir] = await Promise.all([
      realpathAcrossWslDriveMount(entryDir),
      realpathAcrossWslDriveMount(head.gitDir)
    ])
    if ((await containedRelativePath(realEntryDir, realGitDir)) !== '') {
      return { kind: 'rejected' }
    }
  } catch {
    return { kind: 'rejected' }
  }
  return { kind: 'ok', repoSubpath }
}

async function resolveHead(
  fileDir: string,
  options: GitRuntimeOptions
): Promise<{
  oid: string
  commonDir: string
  gitDir: string
  toplevel: string
  prefix: string
  shallow: boolean
} | null> {
  try {
    const routed = routedGitReadOptions(fileDir, options)
    const { stdout } = await gitExecFileAsync(
      [
        ...NON_BARE_PROBE_ARGS,
        '--git-dir',
        '--git-common-dir',
        '--show-prefix',
        '--is-shallow-repository',
        // Last but the oid --verify prints at the end, so newlines in the root path stay framed.
        '--show-toplevel',
        '--verify',
        '--quiet',
        'HEAD^{commit}'
      ],
      routed
    )
    // The prefix line is empty at the repo root, so split without trimming inner lines.
    const answer = readNonBareProbe(stdout)
    if (answer === null) {
      return null
    }
    const eol = stdout.includes('\r\n') ? '\r\n' : '\n'
    const [gitDir, commonDir, prefix, shallow, ...tail] = answer.split(eol)
    const oid = tail.pop()
    const toplevel = tail.join(eol)
    if (!gitDir || !commonDir || !toplevel || prefix === undefined || !oid) {
      return null
    }
    const isAbsolute = /^([a-zA-Z]:)?[\\/]/.test(commonDir)
    return {
      oid,
      prefix,
      gitDir: hostGitPath(gitDir, fileDir, routed),
      toplevel: hostGitPath(toplevel, fileDir, routed),
      commonDir: isAbsolute ? commonDir : `${fileDir}/${commonDir}`,
      shallow: shallow === 'true'
    }
  } catch {
    // No commits yet, or not inside a repository.
    return null
  }
}

function withoutGlobalGitConfig(): NodeJS.ProcessEnv {
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' }
  // WSL git only sees variables listed in WSLENV.
  addWslEnvKeys(env, ['GIT_CONFIG_GLOBAL'])
  return env
}

async function runBlame(
  fileDir: string,
  fileName: string,
  oid: string,
  options: GitRuntimeOptions,
  withoutGlobalConfig = false
): Promise<{ stdout: string } | 'too-large' | null> {
  try {
    const { stdout } = await gitExecFileAsync(
      [
        'blame',
        '--encoding=UTF-8',
        '--root',
        '--incremental',
        // Source-line coordinates: a textconv driver would renumber lines away from headText.
        '--no-textconv',
        oid,
        '--',
        fileName
      ],
      {
        ...gitReadOptionsForWorktree(fileDir, options),
        ...(withoutGlobalConfig ? { env: withoutGlobalGitConfig() } : {})
      }
    )
    return { stdout }
  } catch (error) {
    if (isMaxBufferOverflowError(error)) {
      return 'too-large'
    }
    // A global blame.ignoreRevsFile naming a file this repo lacks fails every blame, and git can't
    // clear that multi-valued key from the command line, so retry once without global config.
    const stderr = readGitCommandFailureStderr(error) ?? ''
    if (!withoutGlobalConfig && stderr.includes('could not open object name list')) {
      return runBlame(fileDir, fileName, oid, options, true)
    }
    return null
  }
}

async function readBlame(
  fileDir: string,
  fileName: string,
  repoPath: string,
  oid: string,
  options: GitRuntimeOptions
): Promise<GitBlameResult> {
  const readOptions = { ...options, admissionTier: options.admissionTier ?? 'background' }
  // The raw blob, in the same line coordinates as `blame --no-textconv`; filtered lines read as
  // edits rather than shifting attribution. `oid:path` is repo-root relative from any cwd.
  const blobRead = readGitBlobAtOidPath(fileDir, oid, repoPath, readOptions, { mode: 'raw' })
  const [blob, blameOutput] = await Promise.all([
    blobRead,
    runBlame(fileDir, fileName, oid, readOptions)
  ])

  if (blob.tooLarge || blameOutput === 'too-large') {
    return { kind: 'too-large' }
  }
  if (!blob.exists) {
    return blob.failed ? UNAVAILABLE : { kind: 'untracked' }
  }
  if (blob.isBinary || blameOutput === null) {
    return UNAVAILABLE
  }
  return {
    kind: 'ready',
    headOid: oid,
    headText: blob.content,
    ...parseGitBlameIncremental(blameOutput.stdout)
  }
}
