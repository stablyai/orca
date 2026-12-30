import { gitExecFileAsyncBuffer } from '../../git/command-runner/git-exec-file'
import { routeLocalGitOptions } from '../../git/command-runner/host-routing/local-git-runtime-route'
import { distroWorktreeWorkMayStart } from '../../git/worktrees/catalog/worktree-list-from-records'
import { areWorktreePathsEqual } from '../../git/worktrees/catalog/worktree-path-comparison'
import {
  WORKTREE_REMOVAL_REGISTRATION_TIMEOUT_MS,
  type GitWorktreeExecOptions
} from '../../git/worktrees/worktree-operation-options'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import { parseWorktreeList } from '../../../shared/git/worktrees/git-worktree-porcelain-parser'
import type { GitWorktreeInfo } from '../../../shared/worktree/types'
import { checkoutIdentityVerdict } from './worktree-removal-path-identity'

const WORKTREE_HEADER = 'worktree '
const AMBIENT_GIT_REPOSITORY_ENV = ['GIT_DIR', 'GIT_COMMON_DIR', 'GIT_WORK_TREE'] as const
// Windows paths must be drive-rooted or UNC-rooted (`\\?\` namespaces included); drive-relative `C:x` is not.
const WIN32_HOST_ABSOLUTE_PATH = /^(?:[A-Za-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+)/

export type CheckoutRegistrationAfterTrash = 'absent' | 'registered' | 'unknown'

type RemovalCheckoutLocation = { repoPath: string; worktreePath: string }

/**
 * After trash. 'registered' means a certified, lossless Git read lists exactly this path; it is a
 * compatibility signal only, never proof that a new checkout exists. Any failure, timeout, abort,
 * uncertifiable or empty read, or possible alias of the path is 'unknown', never 'absent'.
 */
export async function checkoutRegistrationAfterTrash(
  record: RemovalCheckoutLocation,
  options: GitWorktreeExecOptions = {}
): Promise<CheckoutRegistrationAfterTrash> {
  const budget = options.timeout ?? WORKTREE_REMOVAL_REGISTRATION_TIMEOUT_MS
  const deadline = new AbortController()
  const timer = setTimeout(
    () => deadline.abort(new Error('Worktree registration check timed out')),
    budget
  )
  const signal = options.signal
    ? AbortSignal.any([options.signal, deadline.signal])
    : deadline.signal
  try {
    const worktrees = await waitForPromiseWithSignal(
      readCertifiedWorktreeGraph(record, options, signal, budget),
      signal
    )
    signal.throwIfAborted()
    if (!worktrees || worktrees.length === 0) {
      return 'unknown'
    }
    if (worktrees.some((worktree) => areWorktreePathsEqual(worktree.path, record.worktreePath))) {
      return 'registered'
    }
    const identity = checkoutIdentityVerdict(record, worktrees, signal)
    // A hung native fs call is abandoned at the deadline; its late rejection must stay handled.
    identity.catch(() => {})
    const verdict = await waitForPromiseWithSignal(identity, signal)
    signal.throwIfAborted()
    return verdict
  } catch {
    // Abort, timeout, Git or fs errors settle unknown here instead of failing the background job.
    return 'unknown'
  } finally {
    clearTimeout(timer)
  }
}

/** True only for an absolute path in this host's own syntax, the only kind native fs calls resolve as written. */
export function isHostNativeAbsolutePath(path: string, platform = process.platform): boolean {
  if (platform === 'win32') {
    return WIN32_HOST_ABSOLUTE_PATH.test(path)
  }
  // POSIX: rooted at `/`; `//x` would be read as a Windows UNC spelling by path helpers.
  return path.startsWith('/') && !path.startsWith('//')
}

/** True for WSL UNC paths in any spelling, including the `\\?\` and `\\?\UNC\` namespaces. */
export function isWslPathInAnySpelling(path: string): boolean {
  const withoutNamespace = path
    .replace(/^[\\/]{2}\?[\\/]UNC[\\/]/i, '\\\\')
    .replace(/^[\\/]{2}\?[\\/]/, '')
  return parseWslUncPath(withoutNamespace) !== null
}

/** Null when the listing cannot be certified complete and byte-exact; the caller treats it as unknown. */
async function readCertifiedWorktreeGraph(
  record: RemovalCheckoutLocation,
  options: GitWorktreeExecOptions,
  signal: AbortSignal,
  timeout: number
): Promise<GitWorktreeInfo[] | null> {
  // WSL output is translated line by line, which is lossy, so only host Git can certify.
  if (
    options.wslDistro ||
    routeLocalGitOptions<{ cwd: string; wslDistro?: string }>({ cwd: record.repoPath }).wslDistro ||
    isWslPathInAnySpelling(record.repoPath) ||
    isWslPathInAnySpelling(record.worktreePath) ||
    !isHostNativeAbsolutePath(record.repoPath) ||
    !isHostNativeAbsolutePath(record.worktreePath)
  ) {
    return null
  }
  // Listing could start that distro, and its WSL path would settle unknown anyway.
  if (await distroWorktreeWorkMayStart(record.repoPath)) {
    return null
  }
  // Ambient repository overrides would make Git list some other repository.
  if (AMBIENT_GIT_REPOSITORY_ENV.some((name) => process.env[name] !== undefined)) {
    return null
  }
  // Git before 2.36 rejects -z; that throws and settles unknown.
  const { stdout } = await gitExecFileAsyncBuffer(['worktree', 'list', '--porcelain', '-z'], {
    cwd: record.repoPath,
    signal,
    timeout,
    ...(options.admissionTier ? { admissionTier: options.admissionTier } : {})
  })
  signal.throwIfAborted()
  const worktrees = parseCertifiedWorktreeList(stdout)
  if (
    !worktrees ||
    worktrees.some(
      (worktree) =>
        isWslPathInAnySpelling(worktree.path) || !isHostNativeAbsolutePath(worktree.path)
    )
  ) {
    return null
  }
  return worktrees
}

/** Every record framed, every path decoded reversibly, and every path parsed exactly as framed. */
export function parseCertifiedWorktreeList(stdout: Buffer): GitWorktreeInfo[] | null {
  // Each attribute ends with NUL and each record with one more, so a complete listing ends "\0\0".
  if (stdout.length < 2 || stdout.at(-1) !== 0 || stdout.at(-2) !== 0) {
    return null
  }
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(stdout)
  } catch {
    return null
  }
  const body = text.slice(0, -2)
  if (body === '' || body.endsWith('\0')) {
    return null
  }
  const expectedPaths: string[] = []
  // No field may be empty, so "\0\0" can only be a record boundary.
  for (const record of body.split('\0\0')) {
    const fields = record.split('\0')
    if (fields.some((field) => field === '')) {
      return null
    }
    const [header, ...attributes] = fields
    if (!header.startsWith(WORKTREE_HEADER) || header.length === WORKTREE_HEADER.length) {
      return null
    }
    // The parser keeps the last header in a block, so a second one would overwrite this path.
    if (attributes.some((field) => field.startsWith(WORKTREE_HEADER))) {
      return null
    }
    expectedPaths.push(header.slice(WORKTREE_HEADER.length))
  }
  const worktrees = parseWorktreeList(text, { nulDelimited: true })
  if (
    worktrees.length !== expectedPaths.length ||
    !worktrees.every((worktree, index) => worktree.path === expectedPaths[index])
  ) {
    return null
  }
  return worktrees
}
