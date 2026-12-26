import { lstat, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { isProcessAlive } from '../daemon/endpoint/identity/daemon-process-inspection'
import { gitExecFileAsync } from '../git/command-runner/git-exec-file'
import type { GitRuntimeOptions } from '../git/command-runner/git-runtime-options'
import { AiReviewDiffError } from './ai-review-diff'
import { errorMessage } from '../../shared/errors/error-message'

export type AiReviewSnapshotCheckout = { dir: string; dispose: () => Promise<void> }

const SNAPSHOT_PREFIX = 'orca-ai-review-'
const OWNER_FILE = 'owner-pid'
// Reviewers time out after minutes, so no live review still uses a snapshot this old.
const ABANDONED_AFTER_MS = 6 * 60 * 60_000

/** Removes snapshots whose Orca process exited before cleaning up, from any process on this machine. */
export async function sweepAbandonedAiReviewSnapshots(root = tmpdir()): Promise<void> {
  const names = await readdir(root).catch(() => [])
  for (const name of names) {
    if (!name.startsWith(SNAPSHOT_PREFIX)) {
      continue
    }
    const folder = path.join(root, name)
    const info = await lstat(folder).catch(() => null)
    if (!info?.isDirectory()) {
      continue
    }
    const owner = Number(await readFile(path.join(folder, OWNER_FILE), 'utf8').catch(() => ''))
    const ownerExited =
      Number.isInteger(owner) && owner > 0 && owner !== process.pid && !isProcessAlive(owner)
    if (ownerExited || Date.now() - info.mtimeMs > ABANDONED_AFTER_MS) {
      await rm(folder, { recursive: true, force: true }).catch(() => {})
    }
  }
}

/**
 * Writes a tree's files to a temporary folder through a throwaway index, so a snapshot review starts
 * in exactly that tree; writing it never touches the live working tree, its index or refs.
 */
export async function checkoutAiReviewSnapshot(
  repoCwd: string,
  treeOid: string,
  options: GitRuntimeOptions
): Promise<AiReviewSnapshotCheckout> {
  if (options.wslDistro) {
    // The temporary folder is a host path the WSL git cannot address.
    throw new AiReviewDiffError('Snapshot review is not available for WSL workspaces yet.')
  }
  void sweepAbandonedAiReviewSnapshots().catch(() => {})
  const root = await mkdtemp(path.join(tmpdir(), SNAPSHOT_PREFIX))
  const dir = path.join(root, 'tree')
  const dispose = (): Promise<void> => rm(root, { recursive: true, force: true })
  const env = { ...process.env, GIT_INDEX_FILE: path.join(root, 'index') }
  try {
    await writeFile(path.join(root, OWNER_FILE), String(process.pid))
    const run = (args: string[]): Promise<unknown> =>
      gitExecFileAsync(args, { cwd: repoCwd, env, admissionTier: 'interactive' })
    await run(['read-tree', treeOid])
    // An empty tree checks out nothing, and checkout-index then creates no folder to run the reviewer in.
    await mkdir(dir)
    await run(['checkout-index', '--all', '--force', `--prefix=${dir}${path.sep}`])
    return { dir, dispose }
  } catch (error) {
    await dispose()
    throw new AiReviewDiffError(`Could not check out snapshot ${treeOid}: ${errorMessage(error)}`)
  }
}
