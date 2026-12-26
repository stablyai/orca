import { createHash, randomUUID } from 'node:crypto'
import { basename, dirname, join } from 'node:path'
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
import { windowsFsPath } from '../../../wsl/filesystem/wsl-unc-drive-fs-path'
import { readStampWithinDeadline, type StampProbes } from '../input-stamps/deadline-bounded-stamp'

const UNAVAILABLE: GitBlameResult = { kind: 'unavailable' }

// Reuse requires both the committed baseline and the current ignored-revision inputs.
const blameCache = new GitBlameResultCache()
const blameReadDedupe = new InFlightPromiseDedupe<GitBlameResult>(180_000)
const shallowProbes: StampProbes<string> = new Map()
const MAX_SHALLOW_BYTES = 1024 * 1024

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
  // An earlier probe may hold the old file across a fetch. Join only to wait for it to finish.
  if (
    shallowProbes.has(file) &&
    (await readStampWithinDeadline(shallowProbes, file, read)) === null
  ) {
    return null
  }
  return readStampWithinDeadline(shallowProbes, file, read)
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
  const readInputs = () =>
    Promise.all([
      repoRoot ? readBlameIgnoreRevisionsIdentity(repoRoot, inputOptions) : null,
      head.shallow ? readShallowBoundary(fileDir, head.commonDir, inputOptions) : ''
    ])
  const [ignoreIdentity, boundary] = await readInputs()
  // Never share a token or in-flight read for an unverifiable shallow history.
  const committedBaseline = head.shallow
    ? `${head.oid}+shallow:${boundary ?? randomUUID()}`
    : head.oid
  // Keep unverified ignore settings distinct from verified results.
  const baseline =
    ignoreIdentity === null
      ? `${committedBaseline}+unverified`
      : `${committedBaseline}${ignoreIdentity && `+ignore:${ignoreIdentity}`}`
  if (baseline === knownHeadOid) {
    return { kind: 'unchanged' }
  }
  const fileName = basename(filePath)
  const repoPath = `${head.prefix}${fileName}`
  const key = `${head.commonDir}\0${baseline}\0${repoPath}`
  const cached = blameCache.get(key)
  if (cached) {
    return cached
  }
  return blameReadDedupe.run(key, async () => {
    const read = (cwd: string, name: string, path: string): Promise<GitBlameResult> =>
      readBlame(cwd, name, path, head.oid, options, ignoreIdentity === '')
    let result = await read(fileDir, fileName, repoPath)
    if (result.kind === 'untracked' && repoRoot) {
      const trackedPath = await readTrackedLetterCase(repoRoot, repoPath, inputOptions)
      if (trackedPath !== null) {
        // From the root: this folder's own spelling would prefix the name with the other case.
        result = await read(repoRoot, trackedPath, trackedPath)
      }
    }
    const [nextIgnoreIdentity, nextBoundary] = await readInputs()
    const reusable =
      boundary !== null && boundary === nextBoundary && ignoreIdentity === nextIgnoreIdentity
    if (result.kind === 'ready') {
      // The renderer also compares ready tokens, so a result whose inputs changed must never match.
      result.headOid = reusable ? baseline : `${committedBaseline}+unstable:${randomUUID()}`
    }
    if (reusable && result.kind !== 'unavailable') {
      blameCache.set(key, result)
    }
    return result
  })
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
} | null> {
  try {
    const { stdout } = await gitExecFileAsync(
      [
        'rev-parse',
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
    // The prefix line is empty at the repo root, so split without trimming inner lines.
    const [commonDir, prefix, shallow, ...rootAndOid] = stdout
      .replace(/\r/g, '')
      .replace(/\n$/, '')
      .split('\n')
    const oid = rootAndOid.pop()
    // A repository folder name can itself contain a newline.
    const root = rootAndOid.join('\n')
    if (!commonDir || prefix === undefined || !root || !oid) {
      return null
    }
    const isAbsolute = /^([a-zA-Z]:)?[\\/]/.test(commonDir)
    return {
      oid,
      prefix,
      root,
      // Git answers relative to the physical folder, which a symlinked fileDir does not spell.
      commonDir: isAbsolute ? commonDir : `${root}/${prefix}${commonDir}`,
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
