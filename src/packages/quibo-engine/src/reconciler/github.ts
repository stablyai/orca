import { z } from 'zod'
import type { PullRequest, PullRequestLookup, TicketEvent } from '../contracts'
import { execProcess, type Exec } from '../runner/orca/orca-cli'

const STATES = { OPEN: 'open', MERGED: 'merged', CLOSED: 'closed' } as const
const listed = z.array(
  z.object({
    number: z.number(),
    state: z.enum(['OPEN', 'MERGED', 'CLOSED']),
    closedAt: z.string().nullish()
  })
)

/** `owner/name` of a github.com URL (https, ssh or scp form), else null. */
export function githubSlug(url: string): string | null {
  const match =
    /^(?:https:\/\/(?:[^/@]+@)?|ssh:\/\/git@|git@)github\.com[/:]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(
      url.trim()
    )
  return match ? `${match[1]}/${match[2]}` : null
}

export function createGhPullRequestLookup(exec: Exec = execProcess, remote = 'origin') {
  const find: PullRequestLookup['find'] = async (repo, branch) => {
    try {
      let slug = githubSlug(repo)
      if (!slug) {
        const url = await exec('git', ['-C', repo, 'remote', 'get-url', remote])
        slug = url.code === 0 ? githubSlug(url.stdout) : null
      }
      if (!slug) {
        return null
      }
      // Why -R: gh would otherwise pick a fork's upstream.
      const result = await exec('gh', [
        'pr',
        'list',
        '-R',
        slug,
        `--head=${branch}`,
        '--state=all',
        '--json=number,state,closedAt'
      ])
      if (result.code !== 0) {
        return null
      }
      return listed.parse(JSON.parse(result.stdout)).map((pullRequest) => ({
        number: pullRequest.number,
        state: STATES[pullRequest.state],
        closedAt: pullRequest.closedAt || null
      }))
    } catch {
      return null
    }
  }
  return { find }
}

/** Relaunching after a pull request was closed answers it; only a later close needs Omar. */
export function sinceRelaunch(
  found: PullRequest[] | null,
  history: TicketEvent[]
): PullRequest[] | null {
  const relaunchedAt = history.reduce<string | null>(
    (latest, event) => (event.type === 'claim.claimed' ? event.createdAt : latest),
    null
  )
  return (
    found?.filter(
      (entry) =>
        entry.state !== 'closed' ||
        !entry.closedAt ||
        !relaunchedAt ||
        Date.parse(entry.closedAt) >= Date.parse(relaunchedAt)
    ) ?? null
  )
}
