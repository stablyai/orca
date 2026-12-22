import { z } from 'zod'
import { plainHttpsUrl } from '../tickets/ticket-facts'

const DEPLOYMENTS_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      commits(last: 1) {
        nodes {
          commit {
            deployments(last: 20) {
              nodes { environment latestStatus { state environmentUrl } }
            }
          }
        }
      }
    }
  }
}`
const deploymentSchema = z.object({
  environment: z.string().nullish(),
  latestStatus: z.object({ state: z.string(), environmentUrl: z.string().nullish() }).nullish()
})
const deployed = z.object({
  data: z.object({
    repository: z.object({
      pullRequest: z.object({
        commits: z.object({
          nodes: z.array(
            z.object({
              commit: z.object({ deployments: z.object({ nodes: z.array(deploymentSchema) }) })
            })
          )
        })
      })
    })
  })
})

/** The newest live deployment of the last commit, oldest first in GitHub's answer. */
export async function readPreview(
  gh: (args: string[]) => Promise<unknown>,
  slug: string,
  number: number
): Promise<string | null> {
  const [owner, name] = slug.split('/')
  const answer = deployed.parse(
    await gh([
      'api',
      'graphql',
      '-f',
      `query=${DEPLOYMENTS_QUERY}`,
      '-f',
      `owner=${owner}`,
      '-f',
      `name=${name}`,
      '-F',
      `number=${number}`
    ])
  )
  const urls = answer.data.repository.pullRequest.commits.nodes
    .flatMap(({ commit }) => commit.deployments.nodes)
    .filter(
      ({ environment, latestStatus }) =>
        latestStatus?.state === 'SUCCESS' && !/^prod/i.test(environment ?? '')
    )
    .flatMap(({ latestStatus }) => plainHttpsUrl(latestStatus?.environmentUrl) ?? [])
  return urls.at(-1) ?? null
}
