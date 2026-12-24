import { z } from 'zod'
import type { ExternalPullRequest } from '../contracts'
import { checkSchema, latestCi, latestOfEach } from '../reconciler/pull-request-facts'
import { execProcess, type Exec } from '../runner/orca/orca-cli'

const viewed = z.object({
  state: z.enum(['OPEN', 'MERGED', 'CLOSED']),
  isDraft: z.boolean(),
  reviewDecision: z.string().nullish(),
  statusCheckRollup: z.array(checkSchema).nullish()
})
const FIELDS = Object.keys(viewed.shape).join(',')
const STATES = { OPEN: 'open', MERGED: 'merged', CLOSED: 'closed' } as const
const REVIEW: Record<string, ExternalPullRequest['review']> = {
  APPROVED: 'approved',
  CHANGES_REQUESTED: 'changes',
  REVIEW_REQUIRED: 'pending'
}
const TIMEOUT_MS = 20_000
const AT_ONCE = 4

async function look(
  pull: ExternalPullRequest,
  owner: string,
  exec: Exec
): Promise<ExternalPullRequest | null> {
  try {
    const args = [
      'pr',
      'view',
      String(pull.number),
      '-R',
      `${owner}/${pull.repo}`,
      '--json',
      FIELDS
    ]
    const { code, stdout } = await exec('gh', args, undefined, undefined, TIMEOUT_MS)
    const view = code === 0 ? viewed.parse(JSON.parse(stdout)) : null
    return (
      view && {
        ...pull,
        state: view.state === 'OPEN' && view.isDraft ? 'draft' : STATES[view.state],
        ci: latestCi(latestOfEach(view.statusCheckRollup ?? [])).ciState,
        review: REVIEW[view.reviewDecision ?? ''] ?? 'none'
      }
    )
  } catch {
    return null
  }
}

const nameOf = ({ repo, number }: ExternalPullRequest): string => `${repo}#${number}`

/**
 * What GitHub says now of those that were not merged or closed yet. `unread` names the ones it
 * did not answer for, which keep what was recorded.
 */
export async function refreshPullRequests(
  pulls: readonly ExternalPullRequest[],
  owner: string,
  exec: Exec = execProcess
): Promise<{ now: Map<string, ExternalPullRequest>; unread: string[] }> {
  const now = new Map<string, ExternalPullRequest>()
  const unread: string[] = []
  const open = [...new Map(pulls.map((pull) => [nameOf(pull), pull])).values()].filter(
    ({ state }) => state !== 'merged' && state !== 'closed'
  )
  const next = open.values()
  const work = async (): Promise<void> => {
    for (const pull of next) {
      const found = await look(pull, owner, exec)
      if (found) {
        now.set(nameOf(pull), found)
      } else {
        unread.push(nameOf(pull))
      }
    }
  }
  await Promise.all(Array.from({ length: AT_ONCE }, work))
  return { now, unread: unread.sort() }
}

export const pullRequestNow = (
  pull: ExternalPullRequest,
  now: ReadonlyMap<string, ExternalPullRequest>
): ExternalPullRequest => now.get(nameOf(pull)) ?? pull
