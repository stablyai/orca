import { BoundedMap } from '../../../shared/collections/bounded-map'
import { extractExecError } from '../../git/command-runner/process-capture/exec-error'
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'
import { codeHostReadExecutionScope as githubReadExecutionScope } from '../../source-control/code-host-read-execution-scope'
import { githubHostExecOptions } from '../repositories/github-repository-host'
import type { GitHubRepositoryIdentity as GitHubApiRepository } from '../../../shared/github/repositories/repository-identity'
import type { GitHubRepoExecOptions } from '../repositories/github-api-repository'
import { parseGitHubRestResponse } from './github-rest-response'
import { noteRepositoryRateLimitResponse } from './rate-limit'

type Representation = { etag: string; body: string }
const representations = new BoundedMap<string, Representation>({
  maxEntries: 512,
  maxBytes: 16 * 1024 * 1024,
  maxEntryBytes: 2 * 1024 * 1024,
  sizeOf: (value, key) =>
    Buffer.byteLength(key) + Buffer.byteLength(value.etag) + Buffer.byteLength(value.body)
})
const latestReads = new Map<string, object>()

/** Always revalidate: authenticated 304 responses preserve freshness without spending primary quota.
 *  Not for bodies with signed links (rendered HTML, file contents): GitHub's ETag ignores their expiry. */
export async function revalidateGitHubRestJson(
  repository: GitHubApiRepository,
  endpoint: string,
  options: GitHubRepoExecOptions
): Promise<string> {
  const execution = {
    ...options,
    ...githubHostExecOptions(repository)
  }
  const key = JSON.stringify([githubReadExecutionScope(execution), endpoint])
  const token = {}
  latestReads.set(key, token)
  const ownsKey = (): boolean => latestReads.get(key) === token
  const previous = representations.get(key)
  const args = ['api', endpoint, '--include']
  if (previous) {
    args.push('-H', `If-None-Match: ${previous.etag}`)
  }
  try {
    let stdout: string
    try {
      stdout = (await ghExecFileAsync(args, execution)).stdout
    } catch (error) {
      const failed = extractExecError(error).stdout
      if (!failed || parseGitHubRestResponse(failed)?.status !== 304) {
        throw error
      }
      stdout = failed
    }
    const response = parseGitHubRestResponse(stdout)
    if (!response) {
      throw new Error('GitHub REST response is missing HTTP headers')
    }
    noteRepositoryRateLimitResponse(repository, response, execution)
    if (response.status === 304) {
      if (!previous) {
        throw new Error('GitHub returned HTTP 304 without a cached representation')
      }
      return previous.body
    }
    if (response.status !== 200) {
      throw new Error(`Unexpected GitHub REST response: HTTP ${response.status}`)
    }
    JSON.parse(response.body)
    if (ownsKey()) {
      representations.delete(key)
      if (response.etag) {
        representations.set(key, { etag: response.etag, body: response.body })
      }
    }
    return response.body
  } catch (error) {
    if (ownsKey()) {
      representations.delete(key)
    }
    throw error
  } finally {
    if (ownsKey()) {
      latestReads.delete(key)
    }
  }
}
