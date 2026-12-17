import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import {
  gitReadOptionsForWorktree,
  type GitRuntimeOptions
} from '../../command-runner/git-runtime-options'
import { readStampWithinDeadline, type StampProbes } from '../input-stamps/deadline-bounded-stamp'
import { readStampedGitConfig, type StampedGitConfig } from '../input-stamps/stamped-git-config'
import { canProveUnchangedByStamp, readHostFilesStamp } from '../input-stamps/worktree-diff-stamp'

const configuredFiles = new WeakMap<StampedGitConfig, Promise<readonly string[] | null>>()
const ignoreFileProbes: StampProbes = new Map()

/** Empty means no ignored revisions; null means reuse cannot be proved on this host. */
export async function readBlameIgnoreRevisionsIdentity(
  repoRoot: string,
  options: GitRuntimeOptions
): Promise<string | null> {
  const config = await readStampedGitConfig(repoRoot, options)
  if (config && !config.hasBlameIgnoreRevsFile) {
    return ''
  }
  let read = config ? configuredFiles.get(config) : undefined
  if (!read) {
    // Shared reads must not inherit the first editor's cancellation.
    const { signal: _signal, ...sharedOptions } = options
    read = readConfiguredFiles(repoRoot, sharedOptions)
    if (config) {
      configuredFiles.set(config, read)
    }
  }
  const files = await read
  if (!files) {
    if (config && configuredFiles.get(config) === read) {
      configuredFiles.delete(config)
    }
    return null
  }
  const nonemptyFiles = files.filter((file) => file !== '')
  if (nonemptyFiles.length === 0) {
    return ''
  }
  // WSL and other unstampable config contexts must reread blame, not reuse host-only evidence.
  if (!config) {
    return null
  }
  // Git's setup resolves these relative to the repository root even when blame starts in a subdir.
  // Include every named input even around empty overrides; Git owns their interpretation.
  // Config stamps also fence a setting that changes and changes back while blame runs.
  const paths = [...config.files, ...nonemptyFiles.map((file) => resolve(repoRoot, file))]
  const stamp = await readStampWithinDeadline(ignoreFileProbes, JSON.stringify(paths), () =>
    readHostFilesStamp(paths)
  )
  return stamp && canProveUnchangedByStamp(stamp)
    ? createHash('sha256')
        .update(JSON.stringify([files, stamp.value]))
        .digest('hex')
    : null
}

async function readConfiguredFiles(
  repoRoot: string,
  options: GitRuntimeOptions
): Promise<readonly string[] | null> {
  try {
    const { stdout } = await gitExecFileAsync(
      ['config', '--null', '--path', '--get-all', 'blame.ignoreRevsFile'],
      gitReadOptionsForWorktree(repoRoot, options)
    )
    const values = stdout.split('\0')
    if (values.at(-1) === '') {
      values.pop()
    }
    return values
  } catch (error) {
    const missing =
      typeof error === 'object' && error !== null && 'code' in error && String(error.code) === '1'
    return missing ? [] : null
  }
}
