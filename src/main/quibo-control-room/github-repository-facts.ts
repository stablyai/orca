import { z } from 'zod'
import type { QuiboGithubRepositoryFacts } from '../../shared/quibo/github-repository-facts'
import type { QuiboGetGithubRepositoryFactsArgs } from '../../shared/rpc-contract/quibo/control-room-params'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { ghExecFileAsync } from '../git/command-runner/hosted-cli/gh-exec-file'
import { githubReadProblem } from './github-repositories'

const QUERY = `query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    description
    pullRequests(states: OPEN, first: 100) {
      totalCount
      nodes { reviewRequests { totalCount } }
    }
  }
}`

const ReplySchema = lazyZodSchema(() =>
  z.object({
    data: z.object({
      repository: z.object({
        description: z.string().nullable(),
        pullRequests: z.object({
          totalCount: z.number(),
          nodes: z.array(z.object({ reviewRequests: z.object({ totalCount: z.number() }) }))
        })
      })
    })
  })
)

/** What the Apps list says of a repository, read with this computer's GitHub CLI login. */
export async function getQuiboGithubRepositoryFacts({
  repository,
  ghAccount
}: QuiboGetGithubRepositoryFactsArgs): Promise<QuiboGithubRepositoryFacts> {
  const [owner, name] = repository.split('/')
  try {
    const { stdout } = await ghExecFileAsync(
      ['api', 'graphql', '-f', `query=${QUERY}`, '-f', `owner=${owner}`, '-f', `name=${name}`],
      { host: 'github.com', ghAccount, idempotent: true, timeout: 9_000 }
    )
    const { description, pullRequests } = ReplySchema.parse(JSON.parse(stdout)).data.repository
    const { totalCount, nodes } = pullRequests
    return {
      status: 'ready',
      description: description?.trim() || null,
      openPullRequests: totalCount,
      reviewRequested:
        nodes.length < totalCount
          ? null
          : nodes.filter(({ reviewRequests }) => reviewRequests.totalCount > 0).length
    }
  } catch (error) {
    return error instanceof Error && /Could not resolve to a Repository/i.test(error.message)
      ? { status: 'not-found' }
      : githubReadProblem(error)
  }
}
