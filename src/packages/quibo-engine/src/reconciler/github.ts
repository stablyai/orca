import { z } from 'zod'
import type { EngineContext, PullRequest, PullRequestLookup } from '../contracts'
import { execProcess, type Exec } from '../runner/orca/orca-cli'
import { createMergedChangeReader } from './merged-change'
import { createPullRequestFactsReader } from './pull-request-facts'

const STATES = { OPEN: 'open', MERGED: 'merged', CLOSED: 'closed' } as const
const listed = z.array(
  z.object({
    number: z.number(),
    state: z.enum(['OPEN', 'MERGED', 'CLOSED']),
    closedAt: z.string().nullish(),
    headRefName: z.string(),
    isCrossRepository: z.boolean(),
    comments: z.array(z.object({ body: z.string() }))
  })
)
const FIELDS = 'number,state,closedAt,headRefName,isCrossRepository,comments'

/** The number in a comment line that starts "Superseded by #N" (or a pull request URL). */
export function supersededBy(comments: string[]): number | null {
  const pattern =
    /^\s*superseded by:?\s+(?:#|https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/)(\d+)\b/im
  let match: RegExpExecArray | null = null
  for (const body of comments) {
    match = pattern.exec(body) ?? match
  }
  return match ? Number(match[1]) : null
}

/** `owner/name` of a github.com URL (https, ssh or scp form), else null. */
export function githubSlug(url: string): string | null {
  const match =
    /^(?:https:\/\/(?:[^/@]+@)?|ssh:\/\/git@|git@)github\.com[/:]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(
      url.trim()
    )
  return match ? `${match[1]}/${match[2]}` : null
}

export function createGhPullRequestLookup(
  exec: Exec = execProcess,
  remote = 'origin'
): Required<PullRequestLookup> {
  const slugOf = async (repo: string): Promise<string | null> => {
    const slug = githubSlug(repo)
    if (slug) {
      return slug
    }
    const url = await exec('git', ['-C', repo, 'remote', 'get-url', remote])
    return url.code === 0 ? githubSlug(url.stdout) : null
  }
  const find: PullRequestLookup['find'] = async (repo, branch) => {
    try {
      const slug = await slugOf(repo)
      if (!slug) {
        return null
      }
      const prefix = /^quibo\/ticket-\d+-/.exec(branch)?.[0] ?? branch
      // Why both: only search takes a prefix, but its index lags behind the exact --head.
      const filters = [`--head=${branch}`, `--search=head:${prefix}`]
      const byNumber = new Map<number, PullRequest>()
      for (const filter of filters) {
        // Why -R: gh would otherwise pick a fork's upstream.
        const args = ['pr', 'list', '-R', slug, filter, '--state=all', `--json=${FIELDS}`]
        const result = await exec('gh', args)
        if (result.code !== 0) {
          return null
        }
        for (const entry of listed.parse(JSON.parse(result.stdout))) {
          const ours = entry.headRefName.startsWith(prefix) && !entry.isCrossRepository
          if (ours && !byNumber.has(entry.number)) {
            byNumber.set(entry.number, {
              number: entry.number,
              state: STATES[entry.state],
              closedAt: entry.closedAt || null,
              supersededBy: supersededBy(entry.comments.map((comment) => comment.body))
            })
          }
        }
      }
      return [...byNumber.values()]
    } catch {
      return null
    }
  }
  return {
    find,
    ...createPullRequestFactsReader(exec, slugOf),
    ...createMergedChangeReader(exec, slugOf)
  }
}

/** The git remote the engine's runner uses. */
export const configuredRemote = ({ config }: Pick<EngineContext, 'config'>): string | undefined =>
  z
    .object({ remote: z.string().optional() })
    .safeParse(config.options[config.runner === 'herdr' ? 'herdrRunner' : 'orcaRunner']).data
    ?.remote

export function configuredPullRequests(context: EngineContext): Required<PullRequestLookup> {
  const remote = configuredRemote(context)
  const lookup = async (repository: string) => {
    const scope = { who: 'reconciler', repository, workspacePath: null, branch: null }
    return createGhPullRequestLookup(await context.broker.execFor(execProcess, scope), remote)
  }
  // An unreadable switch must stop these reads, not send them out with another credential.
  const unread = () => null
  return {
    find: (repo, ...rest) => lookup(repo).then((on) => on.find(repo, ...rest), unread),
    facts: (repo, ...rest) => lookup(repo).then((on) => on.facts(repo, ...rest), unread),
    reverts: (repo) => lookup(repo).then((on) => on.reverts(repo), unread),
    mergedChange: (repo, ...rest) =>
      lookup(repo).then((on) => on.mergedChange(repo, ...rest), unread)
  }
}
