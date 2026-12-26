import { access } from 'node:fs/promises'
import { resolve } from 'node:path'
import { translateWslOutputPath } from '../command-runner/host-routing/wsl-path-translation'
import { parseGitConfigBool } from '../refs/maintenance/repo-pack-repack-config'
import { snapshotRemoteNames } from '../refs/snapshot/branch-ref-snapshot'
import { parseGitRevListAheadBehindCounts } from '../../../shared/git/refs/git-rev-list-output'
import { resolveEnterpriseGitHubRemote } from './enterprise-github-remote'
import {
  buildHostedRemoteCommitUrl,
  buildHostedRemoteFileUrl,
  parseHostedRemote
} from './hosted-remote-url'
import { getRemoteFileTarget } from './repo-remote-file-target'
import {
  DEFAULT_BASE_REF_PROBE_TIMEOUT_MS,
  getDefaultBaseRefAsync,
  gitExecOptions,
  type LocalGitExecOptions
} from '../refs/resolution/repo-default-base-ref'
import { gitExecFileAsync } from '../command-runner/git-exec-file'
import { withRepositoryGitCause } from '../repository-git-cause'
import { REMOTE_URL_PROBE_TIMEOUT_MS } from './remote-git-probe-timeout'
import { readRemoteUrl } from './remote-url-read-cache'
import { resolveFileRepository } from '../source-control/file-repository'
import { gitReportedPath } from '../source-control/git-pathspec'
import { stripCredentialsFromMessage } from '../../../shared/git/remotes/git-remote-error'
import { readTrackedLetterCase } from '../source-control/tracked-letter-case'

export async function getRemoteUrl(path: string): Promise<string | null> {
  try {
    const stdout = await readRemoteUrl({ repoPath: path }, 'origin')
    return stdout !== null ? stdout.trim() : null
  } catch {
    return null
  }
}

/**
 * Lists every remote this repository configures with its URL, as `.git/config` orders them.
 *
 * Why `git config --local --list` and not `git remote`: Git sorts `git remote` by name, so it
 * cannot say what the config says first. One read returns the name and the URL together, in
 * definition order. Why `--local`: a global `remote.<name>.url` would otherwise join the answer for
 * a repository that never configured it. Why `--includes`: a single-location read drops
 * `include.path` by default, so a remote the repository's own config pulls in would go missing;
 * includes are still followed only from that file, never from the global or system config.
 *
 * @throws when Git cannot read the config, so an unreadable repository is not reported as one
 *   without remotes.
 */
export async function listRemoteUrls(
  repoPath: string,
  options: LocalGitExecOptions = {}
): Promise<{ name: string; url: string }[]> {
  const readConfig = async (scope: string[]): Promise<string> =>
    (
      await withRepositoryGitCause(
        repoPath,
        options,
        { family: 'refs', reason: 'remote-probe', cache: 'miss' },
        () =>
          // Why --null: a value may contain a newline, and a line-split parser would read the rest
          // of that value as another key. NUL terminates each record unambiguously.
          gitExecFileAsync(['config', ...scope, '--includes', '--list', '--null'], {
            ...gitExecOptions(repoPath, options),
            timeout: REMOTE_URL_PROBE_TIMEOUT_MS
          })
      )
    ).stdout
  let stdout: string
  try {
    stdout = await readConfig(['--local'])
    const extension = stdout
      .split('\0')
      .findLast((record) => /^extensions\.worktreeconfig(?:\n|$)/i.test(record))
    if (extension && parseGitConfigBool(extension.split('\n')[1] ?? null, false)) {
      // Git 2.25 支持 --git-path，返回相对路径时以仓库为基准。
      const path = await gitExecFileAsync(['rev-parse', '--git-path', 'config.worktree'], {
        ...gitExecOptions(repoPath, options),
        timeout: REMOTE_URL_PROBE_TIMEOUT_MS
      })
      const hostPath = translateWslOutputPath(path.stdout.replace(/\r?\n$/, ''), repoPath, options)
      try {
        await access(resolve(repoPath, hostPath))
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
          throw error
        }
        return parseConfiguredRemoteUrls(stdout)
      }
      stdout += await readConfig(['--worktree'])
    }
  } catch {
    throw new Error('failed to list git remotes')
  }
  return parseConfiguredRemoteUrls(stdout)
}

/**
 * `remote.<name>.url` records in the order the config defines them; the first value of a name wins,
 * as Git fetch and `git remote get-url` read it. Records are NUL-terminated, and each is
 * `key\nvalue`, so a newline inside a value stays inside it.
 */
function parseConfiguredRemoteUrls(stdout: string): { name: string; url: string }[] {
  const urls = new Map<string, string>()
  for (const record of stdout.split('\0')) {
    if (record === '') {
      continue
    }
    const newline = record.indexOf('\n')
    if (newline === -1) {
      continue
    }
    const match = /^remote\.(.+)\.url$/.exec(record.slice(0, newline))
    if (match && !urls.has(match[1])) {
      urls.set(match[1], record.slice(newline + 1))
    }
  }
  return [...urls].map(([name, url]) => ({ name, url: stripCredentialsFromMessage(url.trim()) }))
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
  worktreePath: string,
  relativePath: string,
  line: number,
  endLine?: number,
  options: LocalGitExecOptions = {}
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

export async function getRemoteCommitUrl(repoPath: string, sha: string): Promise<string | null> {
  const originUrl = await getRemoteUrl(repoPath)
  const origin =
    originUrl === null
      ? null
      : (parseHostedRemote(originUrl) ?? (await resolveEnterpriseGitHubRemote(repoPath, originUrl)))
  // A repo can keep its web host under any other remote name.
  const remote = origin ?? (await getRemoteFileTarget(repoPath, {}, sha))?.remote ?? null
  return buildHostedRemoteCommitUrl(remote, sha)
}
