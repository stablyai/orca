import { snapshotRemoteNames } from '../refs/snapshot/branch-ref-snapshot'
import { parseGitRevListAheadBehindCounts } from '../../../shared/git/refs/git-rev-list-output'
import { resolveEnterpriseGitHubRemote } from './enterprise-github-remote'
import {
  buildHostedRemoteCommitUrl,
  buildHostedRemoteFileUrl,
  buildHostedRemoteRepoLink,
  parseHostedRemote,
  type HostedRemote
} from './hosted-remote-url'
import { getRemoteFileTarget } from './repo-remote-file-target'
import { resolveSelfHostedRemote, type WebRemoteOptions } from './self-hosted-remote'
import { resolveSshAliasRemote } from './ssh-alias-remote'
import type { RemoteRepoWebLink } from '../../../shared/git/remotes/remote-repo-web-link'
import {
  DEFAULT_BASE_REF_PROBE_TIMEOUT_MS,
  getDefaultBaseRefAsync,
  gitExecOptions,
  type LocalGitExecOptions
} from '../refs/resolution/repo-default-base-ref'
import { gitExecFileAsync } from '../command-runner/git-exec-file'
import { withRepositoryGitCause } from '../repository-git-cause'
import { readRemoteUrl } from './remote-url-read-cache'
import { readCachedRemoteVerbose } from './remote-verbose-cache'
import { resolveFileRepository } from '../source-control/file-repository'
import { gitReportedPath } from '../source-control/git-pathspec'
import { readTrackedLetterCase } from '../source-control/tracked-letter-case'
import { parseGitRemoteFetchUrls } from '#shared/git/remotes/git-remote-url-index'

/** Origin is the fallback, so a slow history walk must not hold the click. */
const COMMIT_REMOTE_LOOKUP_TIMEOUT_MS = 1_000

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
      if (value && value !== '.') {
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
  worktreePath: string,
  relativePath: string,
  line: number,
  endLine?: number,
  options: WebRemoteOptions = {}
): Promise<string | null> {
  const { repoPath, filePath } = await resolveFileRepository(worktreePath, relativePath, options)
  const target = await getRemoteFileTarget(repoPath, options)
  if (!target) {
    return null
  }
  // Hosted paths are case-sensitive even where this computer's are not.
  const trackedPath = await readTrackedLetterCase(repoPath, filePath, options)
  return buildHostedRemoteFileUrl(
    target.remote,
    trackedPath ?? gitReportedPath(filePath, repoPath, options),
    target.ref,
    line,
    endLine,
    target.atBranch
  )
}

/** GitHub opens a commit from anywhere in the fork network. Unrelated GitHub repos keep opening on origin. */
async function originOpensEveryCommit(repoPath: string, origin: HostedRemote): Promise<boolean> {
  const remotes = parseGitRemoteFetchUrls(await readCachedRemoteVerbose(repoPath).catch(() => ''))
  return [...remotes].every(
    ([name, url]) =>
      name === 'origin' ||
      (origin.provider === 'github' && parseHostedRemote(url)?.host === origin.host)
  )
}

export async function getRemoteCommitUrl(
  repoPath: string,
  sha: string,
  options: WebRemoteOptions = {}
): Promise<string | null> {
  const originUrl = await getRemoteUrl(repoPath)
  const origin =
    originUrl === null
      ? null
      : (parseHostedRemote(originUrl) ?? (await resolveEnterpriseGitHubRemote(repoPath, originUrl)))
  if (origin && (await originOpensEveryCommit(repoPath, origin))) {
    return buildHostedRemoteCommitUrl(origin, sha)
  }
  // A fork's origin can lag the remote that actually published this commit.
  const timeoutMs = origin ? COMMIT_REMOTE_LOOKUP_TIMEOUT_MS : undefined
  const published = await getRemoteFileTarget(repoPath, options, sha, timeoutMs)
  return buildHostedRemoteCommitUrl(published?.remote ?? origin, sha)
}

/** The default remote's repository page, on any server the file and commit links know. */
export async function getRemoteRepoLink(
  repoPath: string,
  options: WebRemoteOptions = {}
): Promise<RemoteRepoWebLink | null> {
  const remoteName = await getDefaultRemote(repoPath, options).catch(() => 'origin')
  try {
    const url = await readRemoteUrl({ repoPath, wslDistro: options.wslDistro }, remoteName)
    if (!url) {
      return null
    }
    const remote =
      parseHostedRemote(url.trim()) ??
      (await resolveSshAliasRemote(repoPath, url.trim(), options)) ??
      (await resolveSelfHostedRemote(repoPath, remoteName, url.trim(), options))
    return buildHostedRemoteRepoLink(remote)
  } catch {
    return null
  }
}
