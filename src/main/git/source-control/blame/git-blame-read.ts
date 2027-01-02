import { createHash, randomUUID } from 'node:crypto'
import { basename, dirname, join, resolve } from 'node:path'
import type { GitBlameResult } from '../../../../shared/git/blame/git-blame-types'
import { parseGitBlameIncremental } from '../../../../shared/git/blame/git-blame-incremental-parser'
import { InFlightPromiseDedupe } from '../../../../shared/concurrency/in-flight-promise-dedupe'
import {
  type GitRuntimeOptions,
  gitReadOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { peekWslGitReadEnvironment } from '../../command-runner/host-routing/wsl-git-read-environment'
import { usesHostGitForWslLinkedWorktree } from '../../command-runner/host-routing/wsl-linked-worktree-git-routing'
import { isMaxBufferOverflowError } from '../../command-runner/process-capture/max-buffer-overflow'
import { readGitBlobAtOidPath } from '../diffs/git-blob-read'
import { readGitCommandFailureStderr } from '../../../../shared/git/commands/git-command-failure-text'
import { GitBlameResultCache } from './git-blame-result-cache'
import { readBlameIgnoreRevisionsIdentity } from './git-blame-ignore-revisions'
import { readTrackedLetterCase } from '../tracked-letter-case'
import { resolveWorktreeHostPath } from '../../../../shared/git/metadata/git-metadata-path'
import { wslDistroForCommand } from '../../../../shared/file-access/wsl-paths'
import { addWslEnvKeys } from '../../../../shared/shell/wsl/wsl-env'
import { readNodeFileWithinLimit } from '#shared/file-content/node-bounded-file-reader'
import { exitedWithCode1 } from '#shared/git/branches/git-optional-stdout'
import {
  realpathAcrossWslDriveMount,
  windowsFsPath
} from '../../../wsl/filesystem/wsl-unc-drive-fs-path'
import { readStampWithinDeadline, type StampProbes } from '../input-stamps/deadline-bounded-stamp'
import { readStampedGitConfig, type StampedGitConfig } from '../input-stamps/stamped-git-config'
import { resolveGitConfigPath } from '../input-stamps/stamped-git-config-parser'
import { canProveUnchangedByStamp, readHostFilesStamp } from '../input-stamps/worktree-diff-stamp'
import {
  containedRelativePath,
  NON_BARE_PROBE_ARGS,
  readGitEntryDir,
  readNonBareProbe
} from '../nested-repo/resolve-nested-repo-path'

const UNAVAILABLE: GitBlameResult = { kind: 'unavailable' }

// Worktrees at the same commit can have different author maps and ignored revisions.
const blameCache = new GitBlameResultCache()
const blameReadDedupe = new InFlightPromiseDedupe<GitBlameResult>(180_000)
const shallowProbes: StampProbes<string> = new Map()
const mailmapProbes: StampProbes = new Map()
const MAX_SHALLOW_BYTES = 1024 * 1024

async function readFreshBlameInput<T>(
  probes: StampProbes<T>,
  key: string,
  read: () => Promise<T | null>
): Promise<T | null> {
  // A probe started before a fetch or edit may still see the previous file.
  if (probes.has(key) && (await readStampWithinDeadline(probes, key, read)) === null) {
    return null
  }
  return readStampWithinDeadline(probes, key, read)
}

async function readMailmapIdentity(
  repoRoot: string,
  blameDir: string,
  options: GitRuntimeOptions,
  config: StampedGitConfig | null
): Promise<string | null> {
  const paths = [join(repoRoot, '.mailmap')]
  const file = config?.values.get('mailmap.file')
  if (file && /^(?:[:%]\(|~(?!\/))/.test(file)) {
    // Only Git can expand :(optional), %(prefix) and ~user.
    try {
      const { stdout } = await gitExecFileAsync(
        ['config', '--null', '--path', '--get', 'mailmap.file'],
        gitReadOptionsForWorktree(repoRoot, options)
      )
      paths.push(resolve(repoRoot, stdout.replace(/\0$/, '')))
    } catch (error) {
      // Git ignores an optional file that does not exist.
      if (!exitedWithCode1(error)) {
        return null
      }
    }
  } else if (file) {
    paths.push(resolveGitConfigPath(file, repoRoot))
  }
  // A blob can be a moving ref or an index entry relative to blame's cwd (e.g. :./authors).
  const blob = config?.values.get('mailmap.blob')
  const [stamp, oid] = await Promise.all([
    readFreshBlameInput(mailmapProbes, JSON.stringify(paths), () => readHostFilesStamp(paths)),
    blob
      ? gitExecFileAsync(
          ['rev-parse', '--verify', '--quiet', '--end-of-options', blob],
          gitReadOptionsForWorktree(blameDir, options)
        ).then(
          ({ stdout }) => stdout.trim(),
          // Git ignores a configured blob that does not exist.
          (error) => (exitedWithCode1(error) ? '' : null)
        )
      : ''
  ])
  if (!stamp || oid === null) {
    return null
  }
  if (!oid && stamp.newestTimestampMs === Number.NEGATIVE_INFINITY) {
    return ''
  }
  const identity = createHash('sha256')
    .update(JSON.stringify([stamp.value, oid]))
    .digest('hex')
  return canProveUnchangedByStamp(stamp) ? identity : `recent:${identity}`
}

async function readAttributionInputs(
  repoRoot: string | null,
  blameDir: string,
  options: GitRuntimeOptions
) {
  if (!repoRoot) {
    return { ignore: null, mailmap: '' }
  }
  const config = await readStampedGitConfig(repoRoot, options)
  const [ignore, mailmap] = await Promise.all([
    readBlameIgnoreRevisionsIdentity(repoRoot, options, config),
    readMailmapIdentity(repoRoot, blameDir, options, config)
  ])
  return { ignore, mailmap }
}

// Deepening can replace one boundary OID with another in the same timestamp bucket.
async function readShallowBoundary(
  cwd: string,
  commonDir: string,
  options: GitRuntimeOptions
): Promise<string | null> {
  const hostDir = resolveWorktreeHostPath(commonDir, options)
  if (!hostDir || process.env.GIT_SHALLOW_FILE) {
    return null
  }
  // A WSL login shell can set GIT_SHALLOW_FILE outside the host environment.
  if (
    options.wslDistro &&
    !peekWslGitReadEnvironment(options.wslDistro) &&
    !usesHostGitForWslLinkedWorktree(cwd, options.wslDistro)
  ) {
    return null
  }
  const file = windowsFsPath(join(hostDir, 'shallow'))
  const read = async () => {
    try {
      const { buffer } = await readNodeFileWithinLimit(file, MAX_SHALLOW_BYTES, {
        regularFileOnly: true
      })
      return createHash('sha256').update(buffer).digest('hex')
    } catch {
      return null
    }
  }
  return readFreshBlameInput(shallowProbes, file, read)
}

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
  const inputOptions = {
    ...options,
    wslDistro: wslDistroForCommand(fileDir, options.wslDistro) ?? undefined
  }
  const repoRoot = resolveWorktreeHostPath(head.root, inputOptions)
  // Before any other read in the repo: a rejected owner's config is untrusted content.
  const owner = await resolveRepoOwner(
    worktreePath,
    repoRoot,
    resolveWorktreeHostPath(head.gitDir, inputOptions),
    options
  )
  if (owner.kind === 'rejected') {
    return UNAVAILABLE
  }
  const { repoSubpath } = owner
  const readInputs = (blameDir: string) =>
    Promise.all([
      readAttributionInputs(repoRoot, blameDir, inputOptions),
      head.shallow ? readShallowBoundary(fileDir, head.commonDir, inputOptions) : ''
    ])
  const [{ ignore: ignoreIdentity, mailmap }, boundary] = await readInputs(fileDir)
  // Never share a token or in-flight read for an unverifiable shallow history.
  const committedBaseline = head.shallow
    ? `${head.oid}+shallow:${boundary ?? randomUUID()}`
    : head.oid
  // Keep unverified ignore settings distinct from verified results.
  const ignoredBaseline =
    ignoreIdentity === null
      ? `${committedBaseline}+unverified`
      : `${committedBaseline}${ignoreIdentity && `+ignore:${ignoreIdentity}`}`
  const baseline =
    mailmap === '' ? ignoredBaseline : `${ignoredBaseline}+mailmap:${mailmap ?? 'unverified'}`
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
    const read = (cwd: string, name: string, path: string): Promise<GitBlameResult> =>
      readBlame(cwd, name, path, head.oid, options, ignoreIdentity === '')
    let blameDir = fileDir
    let result = await read(blameDir, fileName, repoPath)
    if (result.kind === 'untracked' && repoRoot) {
      const trackedPath = await readTrackedLetterCase(repoRoot, repoPath, inputOptions)
      if (trackedPath !== null) {
        // From the root: this folder's own spelling would prefix the name with the other case.
        blameDir = repoRoot
        result = await read(blameDir, trackedPath, trackedPath)
      }
    }
    const [next, nextBoundary] = await readInputs(blameDir)
    const reusable =
      boundary !== null &&
      boundary === nextBoundary &&
      ignoreIdentity === next.ignore &&
      mailmap === next.mailmap
    if (result.kind === 'ready') {
      // The renderer also compares ready tokens, so a result whose inputs changed must never match.
      result.headOid = reusable ? baseline : `${committedBaseline}+unstable:${randomUUID()}`
      result.repoSubpath = repoSubpath
    }
    if (reusable && result.kind !== 'unavailable') {
      blameCache.set(key, result)
    }
    return result
  })
  return withRepoSubpath(result, repoSubpath)
}

// Worktrees sharing a repo share cache entries, but each sees the repo at its own subpath.
function withRepoSubpath(result: GitBlameResult, repoSubpath: string | null): GitBlameResult {
  return result.kind === 'ready' && result.repoSubpath !== repoSubpath
    ? { ...result, repoSubpath }
    : result
}

type RepoOwner = { kind: 'ok'; repoSubpath: string | null } | { kind: 'rejected' }

/**
 * The owning repo's root relative to the worktree, '/'-separated. `repoRoot` is Git's physical
 * toplevel: Git resolves in-tree symlinks itself, including WSL guest links Windows can't follow
 * over 9P. A null subpath (the commit opens at the root) when the root is outside the worktree or
 * can't be resolved. The selected root is trusted as before, so its `.git` may be a symlink. Any
 * other root is rejected unless its own `.git` entry names the gitdir Git found: a tracked bare
 * repo can fake a worktree via `core.worktree`, which Git < 2.38 allows.
 */
async function resolveRepoOwner(
  worktreePath: string,
  repoRoot: string | null,
  gitDir: string | null,
  options: GitRuntimeOptions
): Promise<RepoOwner> {
  if (!repoRoot || !gitDir) {
    return { kind: 'rejected' }
  }
  const [realRoot, realRepoRoot] = await Promise.all([
    realpathAcrossWslDriveMount(worktreePath).catch(() => null),
    // Already physical; realpath only matches the root's spelling (case, 8.3 names, drive mounts).
    realpathAcrossWslDriveMount(repoRoot).catch(() => repoRoot)
  ])
  const repoSubpath = realRoot === null ? null : await containedRelativePath(realRoot, realRepoRoot)
  if (repoSubpath === '') {
    return { kind: 'ok', repoSubpath }
  }
  const entryDir = await readGitEntryDir(realRepoRoot, options)
  if (!entryDir) {
    return { kind: 'rejected' }
  }
  try {
    const [realEntryDir, realGitDir] = await Promise.all([
      realpathAcrossWslDriveMount(entryDir),
      realpathAcrossWslDriveMount(gitDir)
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
  prefix: string
  shallow: boolean
  root: string
  gitDir: string
} | null> {
  try {
    const { stdout } = await gitExecFileAsync(
      [
        // Refuses implicitly discovered bare repos, whose config is tracked content.
        ...NON_BARE_PROBE_ARGS,
        '--git-dir',
        '--git-common-dir',
        '--show-prefix',
        '--is-shallow-repository',
        '--show-toplevel',
        '--verify',
        '--quiet',
        'HEAD^{commit}'
      ],
      gitReadOptionsForWorktree(fileDir, options)
    )
    const answer = readNonBareProbe(stdout)
    if (answer === null) {
      return null
    }
    // The prefix line is empty at the repo root, so split without trimming inner lines.
    const [gitDir, commonDir, prefix, shallow, ...rootAndOid] = answer
      .replace(/\r/g, '')
      .split('\n')
    const oid = rootAndOid.pop()
    // A repository folder name can itself contain a newline.
    const root = rootAndOid.join('\n')
    if (!gitDir || !commonDir || prefix === undefined || !root || !oid) {
      return null
    }
    const isAbsolute = (path: string) => /^([a-zA-Z]:)?[\\/]/.test(path)
    return {
      oid,
      prefix,
      root,
      gitDir: isAbsolute(gitDir) ? gitDir : `${root}/${prefix}${gitDir}`,
      // Git answers relative to the physical folder, which a symlinked fileDir does not spell.
      commonDir: isAbsolute(commonDir) ? commonDir : `${root}/${prefix}${commonDir}`,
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
  ignoreRevisionsDisabled: boolean,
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
        // Pin the empty identity even if config starts ignoring revisions before Git runs.
        ...(ignoreRevisionsDisabled ? ['--ignore-revs-file', ''] : []),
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
    // Git opens configured ignore files before applying command-line resets. A missing global
    // ignore file therefore still needs the existing retry without global config.
    const stderr = readGitCommandFailureStderr(error) ?? ''
    if (!withoutGlobalConfig && stderr.includes('could not open object name list')) {
      return runBlame(fileDir, fileName, oid, options, ignoreRevisionsDisabled, true)
    }
    return null
  }
}

async function readBlame(
  fileDir: string,
  fileName: string,
  repoPath: string,
  oid: string,
  options: GitRuntimeOptions,
  ignoreRevisionsDisabled: boolean
): Promise<GitBlameResult> {
  const readOptions = { ...options, admissionTier: options.admissionTier ?? 'background' }
  // The raw blob, in the same line coordinates as `blame --no-textconv`; filtered lines read as
  // edits rather than shifting attribution. `oid:path` is repo-root relative from any cwd.
  const blobRead = readGitBlobAtOidPath(fileDir, oid, repoPath, readOptions, { mode: 'raw' })
  const [blob, blameOutput] = await Promise.all([
    blobRead,
    runBlame(fileDir, fileName, oid, readOptions, ignoreRevisionsDisabled)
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
