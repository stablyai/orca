import { z } from 'zod'
import type { PullRequestLookup } from '../contracts'
import { execProcess, type Exec } from '../runner/orca/orca-cli'

const STATES = { OPEN: 'open', MERGED: 'merged', CLOSED: 'closed' } as const
const listed = z.array(
  z.object({ number: z.number(), state: z.enum(['OPEN', 'MERGED', 'CLOSED']) })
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
        '--json=number,state'
      ])
      if (result.code !== 0) {
        return null
      }
      return listed.parse(JSON.parse(result.stdout)).map((pullRequest) => ({
        number: pullRequest.number,
        state: STATES[pullRequest.state]
      }))
    } catch {
      return null
    }
  }
  return { find }
}
