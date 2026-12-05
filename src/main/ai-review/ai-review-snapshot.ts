import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { gitExecFileAsync } from '../git/command-runner/git-exec-file'
import type { GitRuntimeOptions } from '../git/command-runner/git-runtime-options'
import { AiReviewDiffError } from './ai-review-diff'

export type AiReviewSnapshotCheckout = { dir: string; dispose: () => Promise<void> }

/**
 * Writes a tree's files to a temporary folder through a throwaway index, so a snapshot review
 * reads exactly that tree: the live working tree, its index and refs are never touched.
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
  const root = await mkdtemp(path.join(tmpdir(), 'orca-ai-review-'))
  const dir = path.join(root, 'tree')
  const dispose = (): Promise<void> => rm(root, { recursive: true, force: true })
  const env = { ...process.env, GIT_INDEX_FILE: path.join(root, 'index') }
  try {
    const run = (args: string[]): Promise<unknown> =>
      gitExecFileAsync(args, { cwd: repoCwd, env, admissionTier: 'interactive' })
    await run(['read-tree', treeOid])
    await run(['checkout-index', '--all', '--force', `--prefix=${dir}${path.sep}`])
    return { dir, dispose }
  } catch (error) {
    await dispose()
    throw new AiReviewDiffError(
      `Could not check out snapshot ${treeOid}: ${error instanceof Error ? error.message : String(error)}`
    )
  }
}
