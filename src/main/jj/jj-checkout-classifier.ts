import { lstat, stat } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import type {
  CheckoutVcsClassification,
  UnresolvedCheckoutVcsReason
} from '../../shared/jj/checkout-vcs-classification'
import { isWslUncPath } from '../../shared/file-access/wsl-paths'
import { formatJjVersion } from '../../shared/jj/jj-version'
import { JJ_WORKSPACE_LIST_TEMPLATE, parseJjWorkspaceList } from '../../shared/jj/jj-workspace-list'
import { extractExecError } from '../git/command-runner/process-capture/exec-error'
import { probeJjAvailability, type JjAvailability } from './jj-availability'
import {
  isJjOperationDivergedError,
  jjExecFileAsync,
  jjReadAtOperationAsync,
  readJjOperationId,
  type JjExecFile,
  type JjExecOptions
} from './jj-exec-file'

/** Git runner passed in by the caller, which keeps this module importable from the Git runner itself. */
export type CheckoutGitExecFile = (
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; signal?: AbortSignal; hostGit: true }
) => Promise<{ stdout: unknown }>

export type ClassifyCheckoutVcsOptions = {
  gitExec: CheckoutGitExecFile
  signal?: AbortSignal
  /** Set when the checkout's commands run inside a WSL distro, whatever its path looks like. */
  wslDistro?: string
  /** Lets callers share one `jj --version` probe per host instead of spawning it per checkout. */
  probeAvailability?: () => Promise<JjAvailability>
  exec?: JjExecFile
}

// Git honors these over `--git-dir`'s own layout, which would let the environment pick the store.
const GIT_STORE_OVERRIDE_ENV = new Set([
  'GIT_DIR',
  'GIT_COMMON_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_NAMESPACE',
  'GIT_OBJECT_DIRECTORY'
])

type MarkerState = 'directory' | 'not-directory' | 'absent' | 'unknown'

function errorCode(err: unknown): unknown {
  return err && typeof err === 'object' && 'code' in err ? err.code : undefined
}

/** Absent only when the entry itself does not exist; a marker whose target cannot be read is unknown. */
async function markerState(path: string): Promise<MarkerState> {
  let entry
  try {
    entry = await lstat(path)
  } catch (err) {
    return errorCode(err) === 'ENOENT' ? 'absent' : 'unknown'
  }
  if (!entry.isSymbolicLink()) {
    return entry.isDirectory() ? 'directory' : 'not-directory'
  }
  try {
    return (await stat(path)).isDirectory() ? 'directory' : 'not-directory'
  } catch {
    return 'unknown'
  }
}

/**
 * Whether a `.jj` directory sits at this checkout root. `unknown` means it could not be inspected;
 * callers deciding whether to delete a checkout should treat that like `present`.
 */
export async function jjDirectoryPresence(
  checkoutPath: string
): Promise<'present' | 'absent' | 'unknown'> {
  const marker = await markerState(join(checkoutPath, '.jj'))
  return marker === 'directory' ? 'present' : marker === 'unknown' ? 'unknown' : 'absent'
}

/** Filesystem identity, so symlinks and case-insensitive spellings compare correctly on every platform. */
async function sameExistingDirectory(left: string, right: string): Promise<boolean> {
  try {
    const [a, b] = await Promise.all([stat(left, { bigint: true }), stat(right, { bigint: true })])
    // Some filesystem providers report no inode; equal zeros prove nothing.
    return a.isDirectory() && b.isDirectory() && a.ino !== 0n && a.dev === b.dev && a.ino === b.ino
  } catch {
    return false
  }
}

function unresolved(
  reason: UnresolvedCheckoutVcsReason,
  detail?: string
): CheckoutVcsClassification {
  return detail ? { kind: 'unresolved', reason, detail } : { kind: 'unresolved', reason }
}

function unresolvedFromFailure(err: unknown): CheckoutVcsClassification {
  const { stderr } = extractExecError(err)
  const detail = (stderr.trim() || (err instanceof Error ? err.message : String(err))).slice(0, 500)
  return unresolved(
    isJjOperationDivergedError(stderr) ? 'operation-diverged' : 'probe-failed',
    detail
  )
}

function stripLineEnding(output: string): string {
  return output.replace(process.platform === 'win32' ? /\r?\n$/ : /\n$/, '')
}

/** The Git store behind this checkout's own `.git`, never one found by walking up or named by env. */
async function gitCommonDirectory(
  gitExec: CheckoutGitExecFile,
  checkoutPath: string,
  signal?: AbortSignal
): Promise<string> {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (!GIT_STORE_OVERRIDE_ENV.has(key.toUpperCase())) {
      env[key] = value
    }
  }
  const { stdout } = await gitExec(
    ['--git-dir', join(checkoutPath, '.git'), 'rev-parse', '--git-common-dir'],
    // hostGit: jj ran on the host, so Git must too or the two would describe different filesystems.
    { cwd: checkoutPath, env, signal, hostGit: true }
  )
  const commonDir = stripLineEnding(String(stdout))
  if (commonDir === '') {
    throw new Error('empty `git rev-parse --git-common-dir` output')
  }
  return resolve(checkoutPath, commonDir)
}

/**
 * Decides whether a checkout is plain Git or a jj workspace sharing its Git store.
 *
 * `checkoutPath` must be the exact root of a checkout the caller is authorized to inspect; jj and
 * Git both search upward from subdirectories, and this does not. The result describes the checkout
 * at the time of the call. It is enough to know that jj manages the checkout; it is not authority
 * to remove or rewrite it, and does not prove `.git` is this workspace's own linked worktree.
 *
 * `native-git` requires proof that no `.jj` entry exists (or that it is not a directory, which jj
 * ignores). `verified-jj` requires jj's current workspace to be registered at this root and the
 * Git store named by this root's `.git` to be the one jj uses. Anything else, including a probe
 * that fails or is cancelled, is unresolved. A plain Git checkout spawns no process.
 */
export async function classifyCheckoutVcs(
  checkoutPath: string,
  options: ClassifyCheckoutVcsOptions
): Promise<CheckoutVcsClassification> {
  const { signal } = options
  const cancelled = (): boolean => signal?.aborted === true
  if (cancelled()) {
    return unresolved('probe-failed', 'cancelled')
  }
  if (!isAbsolute(checkoutPath) || (await markerState(checkoutPath)) !== 'directory') {
    return unresolved('probe-failed', 'checkout root is not an inspectable directory')
  }
  const jjDir = join(checkoutPath, '.jj')
  const jjMarker = await markerState(jjDir)
  if (cancelled() || jjMarker === 'unknown') {
    return unresolved('probe-failed', cancelled() ? 'cancelled' : 'could not inspect .jj')
  }
  if (jjMarker !== 'directory') {
    return { kind: 'native-git' }
  }
  if (options.wslDistro || isWslUncPath(checkoutPath)) {
    return unresolved('unsupported-host')
  }
  const gitMarker = await markerState(join(checkoutPath, '.git'))
  if (gitMarker === 'absent') {
    return unresolved('not-colocated')
  }
  if (gitMarker === 'unknown') {
    return unresolved('probe-failed', 'could not inspect .git')
  }

  const exec = options.exec ?? jjExecFileAsync
  const execOptions: JjExecOptions = { cwd: checkoutPath, signal }
  try {
    const availability = await (options.probeAvailability?.() ??
      probeJjAvailability(exec, execOptions))
    if (availability.status === 'missing') {
      return unresolved('jj-missing')
    }
    if (availability.status === 'unsupported-version') {
      return unresolved('jj-unsupported-version', formatJjVersion(availability.version))
    }

    // One operation for both reads, so they describe the same repo state.
    const operationId = await readJjOperationId(exec, execOptions)
    const listing = await jjReadAtOperationAsync(
      exec,
      operationId,
      ['workspace', 'list', '-T', JJ_WORKSPACE_LIST_TEMPLATE],
      execOptions
    )
    const workspaces = parseJjWorkspaceList(listing.stdout)
    if (!workspaces) {
      return unresolved('probe-failed', 'unrecognized `jj workspace list` output')
    }
    const current = workspaces.filter((workspace) => workspace.current)
    const root = current.length === 1 ? current[0].root : null
    if (!root || !isAbsolute(root) || !(await sameExistingDirectory(root, checkoutPath))) {
      return unresolved('workspace-not-registered')
    }

    const gitRoot = await jjReadAtOperationAsync(exec, operationId, ['git', 'root'], execOptions)
    const jjGitDir = stripLineEnding(gitRoot.stdout)
    const gitCommonDir = await gitCommonDirectory(options.gitExec, checkoutPath, signal)
    if (!isAbsolute(jjGitDir) || !(await sameExistingDirectory(jjGitDir, gitCommonDir))) {
      return unresolved('git-store-mismatch')
    }

    // A primary workspace holds the repo as a directory; a secondary holds a file pointing at it.
    const repoMarker = await markerState(join(jjDir, 'repo'))
    if (cancelled()) {
      return unresolved('probe-failed', 'cancelled')
    }
    if (repoMarker === 'absent' || repoMarker === 'unknown') {
      return unresolved('probe-failed', 'could not inspect .jj/repo')
    }
    return {
      kind: 'verified-jj',
      workspaceName: current[0].name,
      isPrimaryWorkspace: repoMarker === 'directory',
      jjVersion: availability.version
    }
  } catch (err) {
    return unresolvedFromFailure(err)
  }
}
