import { z } from 'zod'
import type { QuiboGithubRepositories } from '../../shared/quibo/github-repositories'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { ghExecFileAsync } from '../git/command-runner/hosted-cli/gh-exec-file'

const PAGE_SIZE = 100
// Exit code 4 is gh's own "authentication required".
const GH_AUTH_EXIT_CODE = 4

const ReplySchema = lazyZodSchema(() =>
  z.array(z.object({ full_name: z.string(), clone_url: z.string(), private: z.boolean() }))
)

/** Why a read through the GitHub CLI failed. */
export function githubReadProblem(error: unknown): {
  status: 'not-installed' | 'signed-out' | 'unavailable'
} {
  const code = error instanceof Error && 'code' in error ? error.code : null
  if (code === 'ENOENT') {
    return { status: 'not-installed' }
  }
  const detail = error instanceof Error ? error.message : ''
  return code === GH_AUTH_EXIT_CODE || /gh auth login|HTTP 401/i.test(detail)
    ? { status: 'signed-out' }
    : { status: 'unavailable' }
}

/** The repositories that this computer's GitHub CLI login can open. Reads only. */
export async function listQuiboGithubRepositories(): Promise<QuiboGithubRepositories> {
  try {
    const { stdout } = await ghExecFileAsync(
      ['api', '--method', 'GET', `user/repos?sort=pushed&per_page=${PAGE_SIZE}`],
      { host: 'github.com', idempotent: true, timeout: 9_000 }
    )
    const repositories = ReplySchema.parse(JSON.parse(stdout))
    return {
      status: 'ready',
      repositories: repositories.map((repository) => ({
        fullName: repository.full_name,
        cloneUrl: repository.clone_url,
        isPrivate: repository.private
      })),
      hasMore: repositories.length === PAGE_SIZE
    }
  } catch (error) {
    return githubReadProblem(error)
  }
}
