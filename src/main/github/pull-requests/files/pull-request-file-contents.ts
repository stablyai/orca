import { BoundedMap } from '../../../../shared/collections/bounded-map'
import { InFlightPromiseDedupe } from '../../../../shared/concurrency/in-flight-promise-dedupe'
import { codeHostReadExecutionScope } from '../../../source-control/code-host-read-execution-scope'
import {
  withGitHubRepoExecution,
  ghRepoExecOptions,
  githubRepoContext,
  type LocalGitExecOptions
} from '../../repositories/github-repository-identity'
import type {
  GitHubPRFile,
  GitHubPRFileContents
} from '../../../../shared/github/pull-requests/pull-request-types'
import { acquire, release } from '../../execution/github-operation-slots'
import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import { createGhRateLimitBlockedError } from '../../../git/command-runner/hosted-cli/gh-rate-limit-breaker'

import { githubHostExecOptions } from '../../repositories/github-repository-host'
import { resolveGitHubRepoExecution } from '../../repositories/github-api-repository'
import type { GitHubRepositoryIdentity as GitHubApiRepository } from '../../../../shared/github/repositories/repository-identity'
import { isMaxBufferOverflowError } from '../../../git/command-runner/process-capture/max-buffer-overflow'
import { noteRepositoryRateLimitSpend, repositoryRateLimitGuard } from '../../api/rate-limit'

const GITHUB_RAW_CONTENT_MAX_BUFFER_BYTES = 8 * 1024 * 1024
const IMMUTABLE_SHA_RE = /^[0-9a-f]{40}$/i

type PRFileRefContent = { content: string; isBinary: boolean; tooLarge?: boolean }

const prFileContentInFlight = new InFlightPromiseDedupe<PRFileRefContent>(60_000)
const mergeBaseByCommits = new BoundedMap<string, Promise<string>>({ maxEntries: 128 })

async function withFileReadSlot<T>(read: () => Promise<T>): Promise<T> {
  await acquire()
  try {
    return await read()
  } finally {
    release()
  }
}

function encodeGitHubContentPath(path: string): string {
  return path.split('/').map(encodeURIComponent).join('/')
}

async function fetchContentAtRef(args: {
  repoPath: string
  connectionId?: string | null
  localGitOptions?: LocalGitExecOptions
  ownerRepo: GitHubApiRepository
  path: string
  ref: string
}): Promise<PRFileRefContent> {
  const ghOptions = {
    ...ghRepoExecOptions(githubRepoContext(args.repoPath, args.connectionId, args.localGitOptions)),
    ...githubHostExecOptions(args.ownerRepo),
    maxBuffer: GITHUB_RAW_CONTENT_MAX_BUFFER_BYTES
  }
  const load = (): Promise<PRFileRefContent> =>
    withFileReadSlot(async (): Promise<PRFileRefContent> => {
      const guard = repositoryRateLimitGuard(args.ownerRepo, 'core', ghOptions)
      if (guard.blocked) {
        throw createGhRateLimitBlockedError('core', guard.resetAt * 1000)
      }
      try {
        noteRepositoryRateLimitSpend(args.ownerRepo, 'core', 1, ghOptions)
        const { stdout } = await ghExecFileAsync(
          [
            'api',
            '--cache',
            '300s',
            '-H',
            'Accept: application/vnd.github.raw',
            `repos/${args.ownerRepo.owner}/${args.ownerRepo.repo}/contents/${encodeGitHubContentPath(args.path)}?ref=${encodeURIComponent(args.ref)}`
          ],
          ghOptions
        )
        const sample = stdout.slice(0, 2048)
        return sample.includes('\u0000')
          ? { content: '', isBinary: true }
          : { content: stdout, isBinary: false }
      } catch (error) {
        if (isMaxBufferOverflowError(error)) {
          return { content: '', isBinary: false, tooLarge: true }
        }
        // Empty text here would show the whole file as added or deleted.
        throw error
      }
    })
  // An unbound CLI can switch accounts without changing the execution environment.
  if (!ghOptions.ghAccount || !IMMUTABLE_SHA_RE.test(args.ref)) {
    return load()
  }
  const key = JSON.stringify([
    codeHostReadExecutionScope(ghOptions),
    args.connectionId,
    args.repoPath,
    args.localGitOptions?.admissionTier,
    args.ownerRepo.host,
    args.ownerRepo.owner,
    args.ownerRepo.repo,
    args.ref,
    args.path
  ])
  return prFileContentInFlight.run(key, load)
}

type PRCommitRange = {
  repoPath: string
  connectionId?: string | null
  localGitOptions?: LocalGitExecOptions
  ownerRepo: GitHubApiRepository
  baseSha: string
  headSha: string
}

function mergeBaseKey(
  { host, owner, repo }: GitHubApiRepository,
  baseSha: string,
  headSha: string
): string {
  return JSON.stringify([host, owner, repo, baseSha, headSha])
}

export function rememberPRMergeBase(
  repository: GitHubApiRepository,
  baseSha: string,
  headSha: string,
  mergeBase: string
): void {
  const key = mergeBaseKey(repository, baseSha, headSha)
  if (!mergeBaseByCommits.has(key)) {
    mergeBaseByCommits.set(key, Promise.resolve(mergeBase))
  }
}

async function fetchMergeBase(args: PRCommitRange): Promise<string> {
  const { ownerRepo } = args
  const ghOptions = {
    ...ghRepoExecOptions(githubRepoContext(args.repoPath, args.connectionId, args.localGitOptions)),
    ...githubHostExecOptions(ownerRepo)
  }
  const guard = repositoryRateLimitGuard(ownerRepo, 'core', ghOptions)
  if (guard.blocked) {
    throw createGhRateLimitBlockedError('core', guard.resetAt * 1000)
  }
  noteRepositoryRateLimitSpend(ownerRepo, 'core', 1, ghOptions)
  const { stdout } = await ghExecFileAsync(
    [
      'api',
      // GitHub lists changed files only on page one; the merge base is on every page.
      `repos/${ownerRepo.owner}/${ownerRepo.repo}/compare/${encodeURIComponent(args.baseSha)}...${encodeURIComponent(args.headSha)}?per_page=1&page=2`,
      '--jq',
      '.merge_base_commit.sha'
    ],
    ghOptions
  )
  const mergeBase = stdout.trim()
  if (!IMMUTABLE_SHA_RE.test(mergeBase)) {
    throw new Error('GitHub did not return the commit this pull request started from.')
  }
  return mergeBase
}

/** The PR's `baseSha` is the base branch tip; diffing from it shows newer base commits as reverted. */
function resolveMergeBase(args: PRCommitRange): Promise<string> {
  const key = mergeBaseKey(args.ownerRepo, args.baseSha, args.headSha)
  const known = mergeBaseByCommits.get(key)
  if (known) {
    return known
  }
  const request = withFileReadSlot(() => fetchMergeBase(args)).catch((error) => {
    mergeBaseByCommits.delete(key)
    throw error
  })
  mergeBaseByCommits.set(key, request)
  return request
}

export async function getPRFileContents(args: {
  repoPath: string
  connectionId?: string | null
  localGitOptions?: LocalGitExecOptions
  prRepo?: GitHubApiRepository | null
  prNumber: number
  path: string
  oldPath?: string
  status: GitHubPRFile['status']
  headSha: string
  baseSha: string
}): Promise<GitHubPRFileContents> {
  return withGitHubRepoExecution(
    args.repoPath,
    args.connectionId,
    args.localGitOptions ?? {},
    async () => {
      const { ownerRepo } = await resolveGitHubRepoExecution(
        args.repoPath,
        args.prRepo,
        args.connectionId,
        args.localGitOptions
      )
      if (!ownerRepo) {
        return {
          original: '',
          modified: '',
          originalIsBinary: false,
          modifiedIsBinary: false
        }
      }

      const read = async (
        path: string,
        ref: string | Promise<string> | null
      ): Promise<PRFileRefContent> => {
        if (ref === null) {
          return { content: '', isBinary: false }
        }
        return fetchContentAtRef({
          repoPath: args.repoPath,
          connectionId: args.connectionId,
          localGitOptions: args.localGitOptions,
          ownerRepo,
          path,
          ref: await ref
        })
      }
      const reads = [
        read(
          args.oldPath ?? args.path,
          args.status === 'added' ? null : resolveMergeBase({ ...args, ownerRepo })
        ),
        read(args.path, args.status === 'removed' ? null : args.headSha)
      ] as const
      // Don't let retries race a still-running side.
      await Promise.allSettled(reads)
      const [original, modified] = await Promise.all(reads)
      return {
        original: original.content,
        modified: modified.content,
        originalIsBinary: original.isBinary,
        modifiedIsBinary: modified.isBinary,
        originalTooLarge: original.tooLarge,
        modifiedTooLarge: modified.tooLarge
      }
    }
  )
}
