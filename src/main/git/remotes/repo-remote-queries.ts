import { snapshotRemoteNames } from '../refs/snapshot/branch-ref-snapshot'
import { parseGitRevListAheadBehindCounts } from '../../../shared/git/refs/git-rev-list-output'
import {
  buildHostedRemoteCommitUrl,
  buildHostedRemoteFileUrl,
  buildHostedRemoteRepoLink
} from './hosted-remote-url'
import type { RemoteRepoWebLink } from '../../../shared/git/remotes/remote-repo-web-link'
import { getRemoteFileTarget } from './repo-remote-file-target'
import {
  DEFAULT_BASE_REF_PROBE_TIMEOUT_MS,
  getDefaultBaseRefAsync,
  gitExecOptions,
  type LocalGitExecOptions
} from '../refs/resolution/repo-default-base-ref'
import { gitExecFileAsync } from '../command-runner/git-exec-file'
import { withRepositoryGitCause } from '../repository-git-cause'
import { readRemoteUrl } from './remote-url-read-cache'
import { gitReportedPath } from '../source-control/git-pathspec'

export async function getRemoteUrl(path: string): Promise<string | null> {
  try {
    const stdout = await readRemoteUrl({ repoPath: path }, 'origin')
    return stdout !== null ? stdout.trim() : null
  } catch {
    return null
  }
}

/** Return the symmetric commit delta, or null when Git cannot prove it. */
export async function getRemoteDrift(
  repoPath: string,
  localRef: string,
  remoteRef: string,
  options: LocalGitExecOptions = {}
): Promise<{ ahead: number; behind: number } | null> {
  try {
    const { stdout } = await withRepositoryGitCause(
      repoPath,
      options,
      { family: 'refs', reason: 'remote-probe', cache: 'uncached' },
      () =>
        gitExecFileAsync(['rev-list', '--left-right', '--count', `${localRef}...${remoteRef}`], {
          ...gitExecOptions(repoPath, options),
          timeout: DEFAULT_BASE_REF_PROBE_TIMEOUT_MS
        })
    )
    const counts = parseGitRevListAheadBehindCounts(stdout)
    if (counts.status !== 'ok') {
      return null
    }
    return { ahead: counts.ahead, behind: counts.behind }
  } catch {
    return null
  }
}

export async function getRecentDriftSubjects(
  repoPath: string,
  localRef: string,
  remoteRef: string,
  limit: number,
  options: LocalGitExecOptions = {}
): Promise<string[]> {
  try {
    const { stdout } = await withRepositoryGitCause(
      repoPath,
      options,
      { family: 'refs', reason: 'remote-probe', cache: 'uncached' },
      () =>
        gitExecFileAsync(
          [
            'log',
            '--no-show-signature',
            '--no-color',
            '--encoding=UTF-8',
            '--format=%s',
            '-n',
            String(limit),
            `${localRef}..${remoteRef}`
          ],
          {
            ...gitExecOptions(repoPath, options),
            timeout: DEFAULT_BASE_REF_PROBE_TIMEOUT_MS
          }
        )
    )
    return stdout.split('\n').filter((subject) => subject.trim().length > 0)
  } catch {
    return []
  }
}

/** Count configured remotes; zero means either none or unavailable. */
export async function getRemoteCount(
  path: string,
  options: LocalGitExecOptions = {}
): Promise<number> {
  try {
    return (await snapshotRemoteNames(path, options)).length
  } catch (err) {
    console.warn('[getRemoteCount] git remote failed', { path, err })
    return 0
  }
}

export async function getDefaultRemote(
  path: string,
  options: LocalGitExecOptions = {},
  knownRemoteNames?: readonly string[]
): Promise<string> {
  const defaultRef = await getDefaultBaseRefAsync(path, options)
  const defaultBranch = defaultRef
    ? defaultRef.includes('/')
      ? defaultRef.split('/').slice(1).join('/')
      : defaultRef
    : null

  if (defaultBranch) {
    try {
      const { stdout } = await withRepositoryGitCause(
        path,
        options,
        { family: 'refs', reason: 'remote-probe', cache: 'uncached' },
        () =>
          gitExecFileAsync(
            ['config', '--get', `branch.${defaultBranch}.remote`],
            gitExecOptions(path, options)
          )
      )
      const value = stdout.trim()
      if (value) {
        return value
      }
    } catch {}
  }

  try {
    let remotes = knownRemoteNames
    if (remotes === undefined) {
      remotes = await snapshotRemoteNames(path, options)
    }
    if (remotes.includes('origin')) {
      return 'origin'
    }
    if (remotes.length === 1) {
      return remotes[0]
    }
    if (remotes.length === 0) {
      throw new Error('Repo has no configured git remotes.')
    }
    throw new Error(
      `Repo has multiple remotes (${remotes.join(', ')}) and no default is configured. Set branch.<default>.remote.`
    )
  } catch (error) {
    if (error instanceof Error) {
      throw error
    }
    throw new Error('Failed to resolve default remote for repo.')
  }
}

export async function getRemoteFileUrl(
  repoPath: string,
  relativePath: string,
  line: number,
  endLine?: number,
  options: LocalGitExecOptions = {}
): Promise<string | null> {
  const target = await getRemoteFileTarget(repoPath, options)
  return target
    ? buildHostedRemoteFileUrl(
        target.remoteUrl,
        gitReportedPath(relativePath, repoPath, options),
        target.ref,
        line,
        endLine,
        target.atBranch
      )
    : null
}

export async function getRemoteCommitUrl(repoPath: string, sha: string): Promise<string | null> {
  const remoteUrl = await getRemoteUrl(repoPath)
  return remoteUrl ? buildHostedRemoteCommitUrl(remoteUrl, sha) : null
}

export async function getRemoteRepoLink(
  repoPath: string,
  options: LocalGitExecOptions = {}
): Promise<RemoteRepoWebLink | null> {
  const remoteName = await getDefaultRemote(repoPath, options).catch(() => 'origin')
  try {
    const remoteUrl = await readRemoteUrl({ repoPath, wslDistro: options.wslDistro }, remoteName)
    return remoteUrl ? buildHostedRemoteRepoLink(remoteUrl.trim()) : null
  } catch {
    return null
  }
}
