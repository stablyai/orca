import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import { resolveGitCommonDirectory } from '#shared/git/metadata/git-common-directory'
import type { Repo } from '#shared/repository/repo-types'
import { fileStatSignature } from '../../filesystem/file-stat-signature'
import {
  BACKGROUND_WORKTREE_FS_PRIORITY,
  withBackgroundWorktreeFsSlot
} from '../../lib/worktree-background-fs-semaphore'

const READ_TIMEOUT_MS = 2_000

type RemoteConfigStamp = { path: string; signature: string }

/** The Git config each location had when Git last reported no remote. */
export const missingRemoteConfigs = new Map<string, RemoteConfigStamp>()

export function getRepoLocationKey(
  repo: Pick<Repo, 'path' | 'connectionId' | 'executionHostId'>
): string {
  return `${getRepoExecutionHostId(repo)}\0${repo.path}`
}

export async function readRemoteConfigStamp(
  repo: Repo,
  signal: AbortSignal,
  configPath?: string
): Promise<RemoteConfigStamp | null> {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(READ_TIMEOUT_MS)])
  const read = withBackgroundWorktreeFsSlot(
    async () => {
      const commonDir = configPath ? null : await resolveGitCommonDirectory(repo.path)
      const path = configPath ?? (commonDir && join(commonDir, 'config'))
      if (!path) {
        return null
      }
      return { path, signature: fileStatSignature(await stat(path, { bigint: true })) }
    },
    {
      priority: BACKGROUND_WORKTREE_FS_PRIORITY.background,
      scopeKey: repo.path,
      boundStallReleases: true,
      signal: deadline
    }
  )
  // Stop waiting at the deadline; a hung read keeps its slot until it settles.
  return waitForPromiseWithSignal(read, deadline).catch(() => null)
}

export async function findReposWithChangedRemoteConfig(
  repos: Repo[],
  signal: AbortSignal
): Promise<Repo[]> {
  const checked = await Promise.all(
    repos.map(async (repo) => {
      const key = getRepoLocationKey(repo)
      const known = missingRemoteConfigs.get(key)
      if (!known || repo.kind === 'folder' || repo.gitRemoteIdentity) {
        return []
      }
      const current = await readRemoteConfigStamp(repo, signal, known.path)
      const changed = current !== null && current.signature !== known.signature
      return changed && missingRemoteConfigs.get(key) === known ? [repo] : []
    })
  )
  return checked.flat()
}
