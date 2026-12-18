import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { BaseRefSearchResult } from '../../../../shared/repository/repo-types'
import type { LocalGitExecOptions } from '../resolution/repo-default-base-ref'
import {
  resolveBranchSnapshotIdentity,
  verifyMemberCheckout,
  type BranchSnapshotGitOptions,
  type BranchSnapshotIdentity
} from './branch-ref-snapshot-identity'
import { BranchRefSnapshotStore, BranchSnapshotIdentityChanged } from './branch-ref-snapshot-store'
import { subscribeGitRefChanges } from '../git-ref-change-signal'
import { readTranslatedWorktreeGraph } from '../../worktrees/catalog/worktree-list-reader'
import { withRepositoryGitCause } from '../../repository-git-cause'
import {
  WslDistroStoppedError,
  wslStopTripwireForPath
} from '../../../wsl/filesystem/wsl-unc-access-gate'
import { withWslStopTripwire } from '../../../wsl/filesystem/wsl-stop-tripwire-scope'
import { routeLocalGitOptions } from '../../command-runner/host-routing/local-git-runtime-route'

/** Throws once the read's WSL distro may have stopped since it began (see wslStopTripwireForPath). */
type UnlessStopped = () => void

const snapshots = new BranchRefSnapshotStore({ subscribe: subscribeGitRefChanges })

async function withIdentity<T>(
  path: string,
  git: BranchSnapshotGitOptions,
  read: (identity: BranchSnapshotIdentity, unlessStopped: UnlessStopped) => Promise<T>
): Promise<T> {
  return withRepositoryGitCause(
    path,
    git,
    { family: 'refs', reason: 'branch-snapshot', cache: 'uncached' },
    () => readWithIdentity(path, git, read)
  )
}

async function readWithIdentity<T>(
  path: string,
  git: BranchSnapshotGitOptions,
  read: (identity: BranchSnapshotIdentity, unlessStopped: UnlessStopped) => Promise<T>
): Promise<T> {
  // A WSL project's reads touch its share or run Git in its distro: once the distro may have
  // stopped (`wsl -t` mid-read), the next one would boot it again, so the read stops instead.
  // Every Git exec the read starts checks it too, right before it spawns (withWslStopTripwire).
  // Routed first: a `C:\` project whose Git runs in a distro names that distro only once routed.
  const unlessStopped = wslStopTripwireForPath(
    path,
    routeLocalGitOptions({ cwd: path, ...git }).wslDistro
  )
  return withWslStopTripwire(unlessStopped, async () => {
    for (let attempt = 0; attempt < 2; attempt++) {
      const identity = await resolveBranchSnapshotIdentity(path, git)
      if (!identity) {
        throw new Error('The project is not a Git repository')
      }
      try {
        if (git.requireCheckoutRoot) {
          await verifyMemberCheckout(identity, unlessStopped)
        }
        unlessStopped()
        return await read(identity, unlessStopped)
      } catch (error) {
        if (!(error instanceof BranchSnapshotIdentityChanged)) {
          throw error
        }
      }
    }
    throw new Error('The Git repository changed while reading branches. Try again.')
  })
}

export function searchBranchRefSnapshot(
  path: string,
  query: string,
  limit: number,
  git: BranchSnapshotGitOptions = {},
  remoteOnly = false
): Promise<BaseRefSearchResult[]> {
  return withIdentity(path, git, (identity) => snapshots.search(identity, query, limit, remoteOnly))
}

export function snapshotRemoteNames(
  path: string,
  git: LocalGitExecOptions = {}
): Promise<string[]> {
  return withIdentity(path, git, (identity) => snapshots.remoteNames(identity))
}

export function snapshotLocalBranchMetadata(path: string, git: LocalGitExecOptions = {}) {
  return withIdentity(path, git, async (identity, unlessStopped) => {
    // allSettled, not all: the read's tripwire scope ends when the read settles, so a sibling
    // still queued when another fails must finish inside it or it could spawn wsl.exe after a stop.
    const [refsRead, worktreesRead, headRead] = await Promise.allSettled([
      snapshots.localRefs(identity),
      readTranslatedWorktreeGraph(identity.cwd, identity.git),
      // HEAD is a file on the share: read it only while the distro hasn't stopped since.
      Promise.resolve()
        .then(unlessStopped)
        .then(() => readFile(join(identity.gitDir, 'HEAD'), 'utf8'))
        .catch(() => {
          // A missing HEAD reads as detached; a stop since must still end the read.
          unlessStopped()
          return ''
        })
    ])
    if (
      refsRead.status === 'rejected' ||
      worktreesRead.status === 'rejected' ||
      headRead.status === 'rejected'
    ) {
      // A stop explains the other failures (Git exiting 1 as WSL goes down), so it wins.
      const reasons = [refsRead, worktreesRead, headRead].flatMap((read) =>
        read.status === 'rejected' ? [read.reason] : []
      )
      throw reasons.find((reason) => reason instanceof WslDistroStoppedError) ?? reasons[0]
    }
    const [refs, worktrees, head] = [refsRead.value, worktreesRead.value, headRead.value]
    const currentRef = /^ref: (refs\/heads\/[^\r\n]+)/.exec(head)?.[1]
    const current =
      currentRef &&
      worktrees.some(
        (worktree) => worktree.branch === currentRef && /[1-9a-f]/i.test(worktree.head)
      )
        ? currentRef.slice('refs/heads/'.length)
        : null
    const worktreePaths = new Map<string, string>()
    for (const worktree of worktrees) {
      if (worktree.branch.startsWith('refs/heads/')) {
        worktreePaths.set(worktree.branch.slice('refs/heads/'.length), worktree.path)
      }
    }
    return { refs, worktreePaths, current }
  })
}
