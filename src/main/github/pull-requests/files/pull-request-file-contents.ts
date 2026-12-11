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

import { githubHostExecOptions } from '../../repositories/github-repository-host'
import { resolveGitHubRepoExecution } from '../../repositories/github-api-repository'
import type { GitHubRepositoryIdentity as GitHubApiRepository } from '../../../../shared/github/repositories/repository-identity'
import { isMaxBufferOverflowError } from '../../../git/command-runner/process-capture/max-buffer-overflow'
import { noteRepositoryRateLimitSpend, repositoryRateLimitGuard } from '../../api/rate-limit'

const GITHUB_RAW_CONTENT_MAX_BUFFER_BYTES = 8 * 1024 * 1024
const PR_FILE_CACHE_IDLE_EVICT_MS = 10 * 60_000
const IMMUTABLE_SHA_RE = /^[0-9a-f]{40}$/i

type PRFileRefContent = { content: string; isBinary: boolean; tooLarge?: boolean }

const prFileContentCache = new BoundedMap<string, PRFileRefContent>({
  maxEntries: 256,
  maxBytes: 16 * 1024 * 1024,
  maxEntryBytes: 2 * 1024 * 1024,
  sizeOf: (value, key) => Buffer.byteLength(key) + Buffer.byteLength(value.content)
})
const prFileContentInFlight = new InFlightPromiseDedupe<PRFileRefContent>(60_000)
let prFileCacheIdleTimer: NodeJS.Timeout | null = null

function touchPrFileCacheIdleTimer(): void {
  if (prFileCacheIdleTimer) {
    clearTimeout(prFileCacheIdleTimer)
    prFileCacheIdleTimer = null
  }
  if (prFileContentCache.size === 0) {
    return
  }
  prFileCacheIdleTimer = setTimeout(() => {
    prFileCacheIdleTimer = null
    prFileContentCache.clear()
  }, PR_FILE_CACHE_IDLE_EVICT_MS)
  prFileCacheIdleTimer.unref()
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
  const cacheable = IMMUTABLE_SHA_RE.test(args.ref)
  const cacheKey = JSON.stringify([
    codeHostReadExecutionScope(ghOptions),
    args.ownerRepo.host ?? '',
    args.ownerRepo.owner,
    args.ownerRepo.repo,
    args.ref,
    args.path
  ])
  if (cacheable) {
    const cached = prFileContentCache.get(cacheKey)
    if (cached !== undefined) {
      touchPrFileCacheIdleTimer()
      return cached
    }
  }
  return prFileContentInFlight.run(cacheKey, async () => {
    if (repositoryRateLimitGuard(args.ownerRepo, 'core', ghOptions).blocked) {
      return { content: '', isBinary: false }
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
      const result: PRFileRefContent = sample.includes('\u0000')
        ? { content: '', isBinary: true }
        : { content: stdout, isBinary: false }
      if (cacheable) {
        prFileContentCache.set(cacheKey, result)
        touchPrFileCacheIdleTimer()
      }
      return result
    } catch (error) {
      if (isMaxBufferOverflowError(error)) {
        const result: PRFileRefContent = { content: '', isBinary: false, tooLarge: true }
        if (cacheable) {
          prFileContentCache.set(cacheKey, result)
          touchPrFileCacheIdleTimer()
        }
        return result
      }
      return { content: '', isBinary: false }
    }
  })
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

      await acquire()
      try {
        const needsOriginal = args.status !== 'added'
        const needsModified = args.status !== 'removed'
        const originalPath = args.oldPath ?? args.path
        const [original, modified] = await Promise.all([
          needsOriginal
            ? fetchContentAtRef({
                repoPath: args.repoPath,
                connectionId: args.connectionId,
                localGitOptions: args.localGitOptions,
                ownerRepo,
                path: originalPath,
                ref: args.baseSha
              })
            : Promise.resolve<{ content: string; isBinary: boolean; tooLarge?: boolean }>({
                content: '',
                isBinary: false
              }),
          needsModified
            ? fetchContentAtRef({
                repoPath: args.repoPath,
                connectionId: args.connectionId,
                localGitOptions: args.localGitOptions,
                ownerRepo,
                path: args.path,
                ref: args.headSha
              })
            : Promise.resolve<{ content: string; isBinary: boolean; tooLarge?: boolean }>({
                content: '',
                isBinary: false
              })
        ])
        return {
          original: original.content,
          modified: modified.content,
          originalIsBinary: original.isBinary,
          modifiedIsBinary: modified.isBinary,
          originalTooLarge: original.tooLarge,
          modifiedTooLarge: modified.tooLarge
        }
      } finally {
        release()
      }
    }
  )
}
