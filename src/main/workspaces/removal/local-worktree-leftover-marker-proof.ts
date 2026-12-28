import { differentCheckoutAtPathError } from '../../../shared/worktree/removal/removal'
import { throwIfSignalAborted } from '../../../shared/concurrency/abort-signal-reason'
import { inspectFinderCleanupRoot } from '../../filesystem/host-tree-removal'
import type { GitWorktreeExecOptions } from '../../git/worktrees/worktree-operation-options'
import {
  toLocalWorktreeRuntimePaths,
  type CheckoutMarkerState,
  type CheckoutRootState,
  type RemoveLocalWorktreeMarkerOptions
} from './local-worktree-filesystem'
import { readCheckoutMarkerState, readCheckoutRootState } from './worktree-removal-gitdir-identity'
import { CLIENT_REMOVAL_HOME } from './worktree-removal-home-guard'
import { isDangerousWorktreeRemovalPath } from './worktree-removal-safety'
import { provesLocalOrphanedWorktree } from './local-orphaned-worktree-proof'

type RemainingMarkerProofArgs = {
  canonicalWorktreePath: string
  repoPath: string
  localWorktreeGitOptions: GitWorktreeExecOptions
  signal?: AbortSignal
  expectedMarker?: string
  forbidAnyMarker?: boolean
}

/** Verify a leftover directory still matches the accepted checkout marker before recursive recovery. */
export async function assertRemainingMarkerBelongsToRepoWorktree(
  args: RemainingMarkerProofArgs,
  leftover: { root: CheckoutRootState; marker: CheckoutMarkerState }
): Promise<Omit<RemoveLocalWorktreeMarkerOptions, 'markerLast'> | null> {
  const { canonicalWorktreePath: path, repoPath, localWorktreeGitOptions: opts, signal } = args
  const expectedMarker =
    args.expectedMarker ?? (leftover.marker.kind === 'file' ? leftover.marker.identity : undefined)
  const forbidAnyMarker = args.forbidAnyMarker || leftover.marker.kind === 'absent'
  const [runtimePath, runtimeRepoPath] = await toLocalWorktreeRuntimePaths(
    [path, repoPath],
    opts,
    signal
  )
  throwIfSignalAborted(signal)
  if (isDangerousWorktreeRemovalPath(runtimePath, runtimeRepoPath, CLIENT_REMOVAL_HOME)) {
    throw new Error(`Refusing to delete protected worktree path: ${path}`)
  }
  const rootBefore = await readCheckoutRootState(path, opts)
  throwIfSignalAborted(signal)
  if (rootBefore.kind === 'absent') {
    return null
  }
  if (rootBefore.kind !== 'directory' || leftover.root.kind !== 'directory') {
    throw differentCheckoutAtPathError(path)
  }
  const changed =
    leftover.root.identity && rootBefore.identity && rootBefore.identity !== leftover.root.identity
  const finderRootId = process.platform === 'darwin' && opts.checkoutRootId
  if (changed) {
    if (finderRootId) {
      await inspectFinderCleanupRoot(path, finderRootId)
    }
    throw differentCheckoutAtPathError(path)
  }
  const before = await readCheckoutMarkerState(path, opts)
  throwIfSignalAborted(signal)
  if (before.kind === 'absent') {
    if (finderRootId) {
      await inspectFinderCleanupRoot(path, finderRootId)
    }
    // `.git` vanished during read-only watcher teardown while a directory still sits at `path`;
    // treat as a swapped-in folder even if the filesystem reused the freed directory inode.
    if (leftover.marker.kind === 'file') {
      throw differentCheckoutAtPathError(path)
    }
    return {
      forbidAnyMarker: true,
      // Never recursively sweep a markerless folder: both marker-lost and markerless admissions only allow empty rmdir.
      ...(expectedMarker !== undefined || forbidAnyMarker ? { requireMarker: true } : {}),
      ...(rootBefore.identity ? { expectedRoot: rootBefore.identity } : {})
    }
  }
  if (
    forbidAnyMarker ||
    before.kind !== 'file' ||
    (expectedMarker !== undefined && before.identity !== expectedMarker)
  ) {
    throw differentCheckoutAtPathError(path)
  }
  const safe = await provesLocalOrphanedWorktree(path, repoPath, opts, CLIENT_REMOVAL_HOME, [
    runtimePath,
    runtimeRepoPath
  ])
  throwIfSignalAborted(signal)
  if (!safe) {
    throw differentCheckoutAtPathError(path)
  }
  const rootAfter = await readCheckoutRootState(path, opts)
  throwIfSignalAborted(signal)
  if (rootAfter.kind === 'absent') {
    return null
  }
  const after = await readCheckoutMarkerState(path, opts)
  throwIfSignalAborted(signal)
  if (
    rootAfter.kind !== 'directory' ||
    (rootBefore.identity && rootAfter.identity && rootAfter.identity !== rootBefore.identity)
  ) {
    throw differentCheckoutAtPathError(path)
  }
  const expectedRoot = rootAfter.identity ?? rootBefore.identity
  if (after.kind === 'absent') {
    throw differentCheckoutAtPathError(path)
  }
  if (after.kind !== 'file' || after.identity !== before.identity) {
    throw differentCheckoutAtPathError(path)
  }
  return {
    expectedMarker: before.identity,
    requireMarker: true,
    ...(expectedRoot ? { expectedRoot } : {})
  }
}
