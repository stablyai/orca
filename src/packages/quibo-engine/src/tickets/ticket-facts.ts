import {
  EngineError,
  type Id,
  type PullRequestReview,
  type Queryable,
  type Ticket,
  type TicketFacts,
  type Timestamp,
  type WorkflowStep
} from '../contracts'

export const FACT_COLUMNS: readonly (readonly [keyof TicketFacts, string])[] = [
  ['sourceUrl', 'source_url'],
  ['branch', 'branch'],
  ['prNumber', 'pr_number'],
  ['prUrl', 'pr_url'],
  ['prState', 'pr_state'],
  ['ciState', 'ci_state'],
  ['ciUrl', 'ci_url'],
  ['previewUrl', 'preview_url'],
  ['ciFirstPassed', 'ci_first_passed'],
  ['reviewRounds', 'review_rounds'],
  ['mergedAt', 'merged_at'],
  ['revertedBy', 'reverted_by'],
  ['checkedAt', 'checked_at']
]

/** Joins as `f` to a query over `tickets`; select FACTS_COLUMN with it. */
export const FACTS_JOIN = 'LEFT JOIN ticket_facts f ON f.ticket_id = tickets.id'

const pairs = FACT_COLUMNS.map(([field, column]) => {
  const time = column.endsWith('_at')
  const value = time
    ? `to_char(f.${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`
    : `f.${column}`
  return `'${field}', ${value}`
})
export const FACTS_COLUMN = `CASE WHEN f.ticket_id IS NOT NULL THEN
  jsonb_build_object(${pairs.join(', ')}) END AS facts`

/** For listed tickets: what was decided, without what reviewers wrote. Goes with FACTS_JOIN. */
export const PULL_REQUEST_COLUMN = `CASE WHEN f.pr_number IS NOT NULL THEN jsonb_build_object(
  'review', coalesce(f.review->>'decision',
    CASE WHEN jsonb_array_length(f.review->'changes') > 0 THEN 'changes'
      WHEN f.review_rounds = 0 THEN 'none' END),
  'checks', f.review->'checks') END AS pull_request`

/** The newest claim of each ticket, as `r`. */
export const LAST_RUN_JOIN = `LEFT JOIN LATERAL (
  SELECT data->>'machineId' AS run_machine_id, created_at AS run_claimed_at FROM events
  WHERE ticket_id = tickets.id AND type = 'claim.claimed' ORDER BY sequence DESC LIMIT 1
) r ON true`

/** A step the workflow no longer has at that index is left out: nobody can tell where it is now. */
export const PLACE_JOIN = `LEFT JOIN LATERAL (
  SELECT p.step_index AS place_index, w.steps AS place_steps
  FROM ticket_positions p JOIN workflows w ON w.name = p.workflow
  WHERE p.ticket_id = tickets.id AND p.workflow = tickets.workflow_name
    AND w.steps -> p.step_index ->> 'name' = p.step
) s ON true`

export type PlaceRow = { place_index: number | null; place_steps: WorkflowStep[] | null }

export function placeOf({
  place_index: index,
  place_steps: steps
}: PlaceRow): Pick<Ticket, 'place'> {
  if (index === null || !steps) {
    return {}
  }
  return {
    place: {
      index,
      steps: steps.map(({ name, kind, verdict }) => ({
        name,
        ...(kind ? { kind } : {}),
        ...(verdict ? { verdict } : {})
      }))
    }
  }
}

/** Kept next to the facts, not in them: listed tickets must not carry what reviewers wrote. */
export type PullRequestHead = {
  head: string | null
  headSeenAt: Timestamp | null
  review: PullRequestReview | null
}
export const NO_HEAD: PullRequestHead = { head: null, headSeenAt: null, review: null }
export const HEAD_COLUMN = `jsonb_build_object('head', f.head_sha, 'headSeenAt',
  to_char(f.head_seen_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  'review', f.review) AS pull`

export type GithubState = TicketFacts & PullRequestHead

/** What GitHub last said about the ticket's pull request, as stored. */
export async function readGithubState(db: Queryable, ticketId: Id): Promise<GithubState | null> {
  const [row] = await db.query<{ facts: TicketFacts | null; pull: PullRequestHead }>(
    `SELECT ${FACTS_COLUMN}, ${HEAD_COLUMN} FROM tickets ${FACTS_JOIN} WHERE tickets.id = $1`,
    [ticketId]
  )
  return row?.facts ? { ...row.facts, ...row.pull } : null
}

export async function saveFacts(
  tx: Queryable,
  ticketId: Id,
  facts: TicketFacts,
  { head, headSeenAt, review }: PullRequestHead = NO_HEAD
): Promise<void> {
  // Locked first, in the order sync locks them.
  await tx.query('SELECT 1 FROM tickets WHERE id = $1 FOR KEY SHARE', [ticketId])
  const columns = [
    ...FACT_COLUMNS.map(([, column]) => column),
    'head_sha',
    'head_seen_at',
    'review'
  ]
  const values = [
    ...FACT_COLUMNS.map(([field]) => facts[field]),
    head,
    headSeenAt,
    review && JSON.stringify(review)
  ]
  await tx.query(
    `INSERT INTO ticket_facts (ticket_id, ${columns.join(', ')})
     VALUES ($1, ${columns.map((_, index) => `$${index + 2}`).join(', ')})
     ON CONFLICT (ticket_id) DO UPDATE SET
     ${columns.map((column) => `${column} = EXCLUDED.${column}`).join(', ')}`,
    [ticketId, ...values]
  )
}

export const NO_FACTS: TicketFacts = {
  sourceUrl: null,
  branch: null,
  prNumber: null,
  prUrl: null,
  prState: null,
  ciState: null,
  ciUrl: null,
  previewUrl: null,
  ciFirstPassed: null,
  reviewRounds: null,
  mergedAt: null,
  revertedBy: null,
  checkedAt: null
}

/** Shown as a link, so only a plain https address without sign-in details is kept. */
export function plainHttpsUrl(value: unknown): string | null {
  const url = typeof value === 'string' && URL.canParse(value) ? new URL(value) : null
  return url?.protocol === 'https:' && !url.username && !url.password && url.href.length <= 2000
    ? url.href
    : null
}

export function requireSourceUrl(value: string): string {
  const url = plainHttpsUrl(value)
  if (!url) {
    throw new EngineError('invalid', 'sourceUrl must be a plain https link')
  }
  return url
}
