import { acquire, release } from '../execution/github-operation-slots'
import { extractExecError } from '../../git/command-runner/process-capture/exec-error'
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'
import { graphqlQueryIsMutation } from '../../git/command-runner/hosted-cli/gh-idempotency'
import { repositoryRateLimitGuard, noteRepositoryRateLimitSpend } from '../api/rate-limit'
import type { GitHubProjectViewError } from '../../../shared/github/projects/project-result-types'
import { errorMessage } from '../../../shared/errors/error-message'
import {
  classifyProjectError,
  driftError,
  rateLimitedError,
  type GhGraphqlError
} from './project-error-classification'
import { type ProjectGhExecOptions, projectHostAuthenticationError } from './project-host-execution'

export type GraphqlVars = Record<string, string | number | boolean | readonly string[]>

export async function runGraphql<T>(
  query: string,
  vars: GraphqlVars,
  exec?: ProjectGhExecOptions
): Promise<
  | { ok: true; data: T }
  | { ok: false; error: GitHubProjectViewError; raw: { stderr: string; stdout: string } }
> {
  const authError = await projectHostAuthenticationError(exec?.host)
  if (authError) {
    return { ok: false, error: authError, raw: { stderr: '', stdout: '' } }
  }
  // Enterprise traffic has separate quota from the shared github.com snapshot; unpinned default-host
  // discovery may target GHE until viewer.url names the host.
  const quotaHost = exec?.quotaHost ?? exec?.host
  const skipSharedQuota = exec?.unpinnedDefaultHost === true && !quotaHost
  if (!skipSharedQuota) {
    const guard = repositoryRateLimitGuard({ host: quotaHost }, 'graphql')
    if (guard.blocked) {
      return { ok: false, error: rateLimitedError(guard), raw: { stderr: '', stdout: '' } }
    }
  }
  await acquire()
  if (!skipSharedQuota) {
    noteRepositoryRateLimitSpend({ host: quotaHost }, 'graphql')
  }
  try {
    // gh -F only types integers; send a JSON body so fractional numbers stay Float.
    const args = [
      'api',
      'graphql',
      '-H',
      'Content-Type: application/json; charset=utf-8',
      '--input',
      '-'
    ]
    const { stdout, stderr } = await ghExecFileAsync(args, {
      encoding: 'utf-8',
      stdin: JSON.stringify({ query, variables: vars }),
      idempotent: exec?.retryTransient !== false && !graphqlQueryIsMutation(query),
      ...(exec?.timeout ? { timeout: exec.timeout } : {}),
      ...(exec?.cwd ? { cwd: exec.cwd } : {}),
      ...(exec?.host ? { host: exec.host } : {})
    })
    try {
      const parsed: { data?: T; errors?: GhGraphqlError[] } = JSON.parse(stdout)
      if (parsed.errors && parsed.errors.length > 0) {
        return {
          ok: false,
          error: classifyProjectError(stderr, stdout, exec?.host),
          raw: { stderr, stdout }
        }
      }
      if (parsed.data === undefined) {
        return {
          ok: false,
          error: driftError('response missing data'),
          raw: { stderr, stdout }
        }
      }
      return { ok: true, data: parsed.data }
    } catch (parseErr) {
      return {
        ok: false,
        error: driftError(`failed to parse response (${errorMessage(parseErr)})`),
        raw: { stderr, stdout }
      }
    }
  } catch (err) {
    // Explicit streams preserve diagnostics that Error.message may truncate.
    const { stderr, stdout: maybeStdout } = extractExecError(err)
    return {
      ok: false,
      error: classifyProjectError(stderr, maybeStdout, exec?.host),
      raw: { stderr, stdout: maybeStdout }
    }
  } finally {
    release()
  }
}
