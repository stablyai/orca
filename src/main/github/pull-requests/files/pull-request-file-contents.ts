import { z } from 'zod'
import { filePreviewExtension } from '#shared/file-preview/file-preview-kind'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { subprojectCommitText } from '../../../git/source-control/submodules/submodule-gitlink-oid'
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
import { parseGitHubRestResponse, type GitHubRestResponse } from '../../api/github-rest-response'
import { noteRepositoryRateLimitSpend, repositoryRateLimitGuard } from '../../api/rate-limit'
import { assertRateLimitBudget } from '../../client/lookup/pr-lookup-rate-limit'
import { gitBlobSha1 } from '../../../git/objects/git-blob-sha1'

const GITHUB_RAW_CONTENT_MAX_BYTES = 8 * 1024 * 1024
const GITHUB_RESPONSE_HEADERS_MAX_BYTES = 64 * 1024
const IMMUTABLE_SHA_RE = /^[0-9a-f]{40}$/i

type PRFileRefContent = { content: string; isBinary: boolean; tooLarge?: boolean }

const prFileContentInFlight = new InFlightPromiseDedupe<PRFileRefContent>(60_000)
const mergeBaseByCommits = new BoundedMap<string, Promise<string>>({ maxEntries: 128 })

const submoduleEntrySchema = lazyZodSchema(() =>
  z.object({ type: z.literal('submodule'), sha: z.string().regex(IMMUTABLE_SHA_RE) })
)

/** GitHub has no raw content for a submodule, so it answers with a JSON description of the entry. */
function submodulePointerText({ mediaType, body }: GitHubRestResponse): string | null {
  // Tracked files, JSON ones included, arrive as application/vnd.github.raw.
  if (mediaType !== 'application/json') {
    return null
  }
  const entry = submoduleEntrySchema.safeParse(JSON.parse(body))
  return entry.success ? subprojectCommitText(entry.data.sha) : null
}

/** For a symlink GitHub serves the target file, but its ETag stays the link's own blob id. */
function symlinkBlobSha({ etag, body }: GitHubRestResponse): string | null {
  const blobSha = /^(?:W\/)?"([0-9a-f]{40})"$/i.exec(etag ?? '')?.[1]
  if (!blobSha) {
    return null
  }
  return gitBlobSha1(Buffer.from(body, 'utf8')) === blobSha.toLowerCase() ? null : blobSha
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
    maxBuffer: GITHUB_RAW_CONTENT_MAX_BYTES + GITHUB_RESPONSE_HEADERS_MAX_BYTES
  }
  const load = async (): Promise<PRFileRefContent> => {
    try {
      const readRaw = async (endpoint: string): Promise<GitHubRestResponse> => {
        const guard = repositoryRateLimitGuard(args.ownerRepo, 'core', ghOptions)
        if (guard.blocked) {
          throw createGhRateLimitBlockedError('core', guard.resetAt * 1000)
        }
        noteRepositoryRateLimitSpend(args.ownerRepo, 'core', 1, ghOptions)
        const { stdout } = await ghExecFileAsync(
          [
            'api',
            '--include',
            '--cache',
            '300s',
            '-H',
            'Accept: application/vnd.github.raw',
            `repos/${args.ownerRepo.owner}/${args.ownerRepo.repo}/${endpoint}`
          ],
          ghOptions
        )
        const parsed = parseGitHubRestResponse(stdout)
        if (!parsed) {
          throw new Error('GitHub REST response is missing HTTP headers')
        }
        return parsed
      }
      let response = await readRaw(
        `contents/${encodeGitHubContentPath(args.path)}?ref=${encodeURIComponent(args.ref)}`
      )
      const submodulePointer = submodulePointerText(response)
      if (submodulePointer !== null) {
        return { content: submodulePointer, isBinary: false }
      }
      // Decoded binaries never match their blob id, so checking them would read each one twice.
      if (response.body.slice(0, 2048).includes('\u0000')) {
        return { content: '', isBinary: true }
      }
      const linkBlob = symlinkBlobSha(response)
      if (linkBlob) {
        // Git diffs a symlink as its target path, so show the link blob like GitHub does.
        // Invalid UTF-8 mismatches too, so a failed read must not hide a regular file.
        response = await readRaw(`git/blobs/${linkBlob}`).catch(() => response)
      }
      // Matches hasPdfHeader; re-encoding decoded text could push the header past 1024 bytes.
      if (
        filePreviewExtension(args.path) === '.pdf' &&
        response.body.slice(0, 1024).includes('%PDF-')
      ) {
        return { content: '', isBinary: true }
      }
      return { content: response.body, isBinary: false }
    } catch (error) {
      if (isMaxBufferOverflowError(error)) {
        return { content: '', isBinary: false, tooLarge: true }
      }
      // Empty text here would show the whole file as added or deleted.
      throw error
    }
  }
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

async function fetchMergeBase(args: PRCommitRange): Promise<string> {
  const { ownerRepo } = args
  const ghOptions = {
    ...ghRepoExecOptions(githubRepoContext(args.repoPath, args.connectionId, args.localGitOptions)),
    ...githubHostExecOptions(ownerRepo)
  }
  await assertRateLimitBudget('core', ownerRepo, ghOptions)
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
  const { host, owner, repo } = args.ownerRepo
  const key = JSON.stringify([host, owner, repo, args.baseSha, args.headSha])
  const known = mergeBaseByCommits.get(key)
  if (known) {
    return known
  }
  const request = fetchMergeBase(args).catch((error) => {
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

      await acquire()
      try {
        const needsOriginal = args.status !== 'added'
        const needsModified = args.status !== 'removed'
        const originalPath = args.oldPath ?? args.path
        const reads = [
          needsOriginal
            ? resolveMergeBase({ ...args, ownerRepo }).then((ref) =>
                fetchContentAtRef({
                  repoPath: args.repoPath,
                  connectionId: args.connectionId,
                  localGitOptions: args.localGitOptions,
                  ownerRepo,
                  path: originalPath,
                  ref
                })
              )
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
        ] as const
        // A failed side must not free this slot while the other read still runs.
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
      } finally {
        release()
      }
    }
  )
}
