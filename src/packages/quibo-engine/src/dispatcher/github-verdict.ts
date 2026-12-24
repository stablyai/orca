import type { PullRequestReview, WorkflowStep } from '../contracts'
import type { GithubState } from '../tickets/ticket-facts'
import type { Merged, Position } from './position'
import { mergeCounts, mergeStepAt } from './position-moves'
import { awaitedReview, pendingAnswers, type ReviewerLook, type ReviewerVerdict } from './reviewer'
import { cleanReport, reasonLine } from './stop-report'

const MINUTE_MS = 60_000
/** Checks appear one by one after a push, so a commit is judged only on a later look. */
const SETTLE_MS = MINUTE_MS
/** With none by then, the repository has no checks for this pull request. */
const NO_CHECKS_MS = 30 * MINUTE_MS
/** GitHub can go on showing the previous commit for a moment after a push. */
const PUSH_LAG_MS = 10 * MINUTE_MS
/** A quiet ticket is read once an hour. */
const SILENT_MS = 3 * 60 * MINUTE_MS
const NOTE_CHARS = 8_000

export type GithubVerdict =
  | ReviewerVerdict
  | { kind: 'passed' }
  | { kind: 'no-pull-request' }
  | { kind: 'merged'; merged: Merged }
  /** `head` came after the PASS. */
  | { kind: 'outdated'; head: string }
  | { kind: 'failed'; why: string; note: string; reviews: string[] }
  | { kind: 'closed'; reason: string }

type Look = {
  state: GithubState | null
  position: Position
  steps: WorkflowStep[]
  index: number
  /** Facts read before the ticket got here say nothing about it. */
  arrivedAt: Date
  now: Date
  /** Requests for changes an earlier return already passed on; only their reviewer can clear them. */
  passedOn: ReadonlySet<string>
  /** The bot this step waits for, if its workflow names one. */
  reviewer?: ReviewerLook
}

type OpenPull = GithubState & { prNumber: number; head: string; review: PullRequestReview }

const short = (commit: string) => commit.slice(0, 12)
const elapsed = (from: string | null, to: string | null) =>
  from && to ? Date.parse(to) - Date.parse(from) : 0

/** The merge of this round; it stands however old the answer is. */
export function mergeOf(state: GithubState | null, position: Position): Merged | null {
  return state?.prState === 'merged' &&
    state.prNumber !== null &&
    state.mergedAt &&
    mergeCounts(position, state.mergedAt)
    ? { number: state.prNumber, at: state.mergedAt }
    : null
}

/** The ticket's pull request in this round, whatever its state. */
export const hasPullRequest = (state: GithubState | null, position: Position): boolean =>
  state !== null &&
  state.prNumber !== null &&
  (state.prState !== 'merged' || mergeOf(state, position) !== null)

function ciFinished({ headSeenAt, checkedAt, review }: OpenPull): boolean {
  const seenFor = elapsed(headSeenAt, checkedAt)
  if (review.running || seenFor < SETTLE_MS) {
    return false
  }
  return review.checks > 0 || review.conflicting || seenFor >= NO_CHECKS_MS
}

function ciWords(pull: OpenPull): string {
  const { review } = pull
  const on = `on commit ${short(pull.head)}`
  if (review.failed.length > 0) {
    return `CI failed ${on}`
  }
  if (!ciFinished(pull)) {
    return review.checks > 0 ? `CI has not finished ${on}` : `CI has not started ${on}`
  }
  return review.checks > 0 ? `CI is green ${on}` : `no checks ran ${on}`
}

/** What is known about `head` against the commit the engine delivered with the last PASS. */
function comparedWithPass(
  { head, headSeenAt, checkedAt }: OpenPull,
  { tested }: Position
): 'same' | 'later' | 'not-shown-yet' {
  const delivered = tested?.delivered ?? tested?.commit
  if (!tested || !delivered || head === delivered) {
    return 'same'
  }
  const isLater = elapsed(tested.at, headSeenAt) > 0 || elapsed(tested.at, checkedAt) >= PUSH_LAG_MS
  return isLater ? 'later' : 'not-shown-yet'
}

function testedWords(position: Position, steps: WorkflowStep[], pull: OpenPull): string {
  const { tested } = position
  if (!tested) {
    return steps.some(({ verdict }) => verdict) ? 'No commit was tested' : ''
  }
  const commit = tested.commit ?? tested.delivered
  const passed = `${tested.step} passed on ${commit ? `commit ${short(commit)}` : 'an unknown commit'}`
  return comparedWithPass(pull, position) === 'later'
    ? `${passed}, and runs again for the newer one once CI has finished`
    : passed
}

function mergeReason(state: GithubState | null, position: Position, steps: WorkflowStep[]): string {
  const number = state?.prNumber
  const reason = `Waiting for the merge of pull request${number ? ` #${number}` : ''} on GitHub`
  if (!state || !isJudgeable(state)) {
    return [reason, state?.prUrl].filter(Boolean).join('. ')
  }
  const conflict = state.review.conflicting ? ', and it conflicts with its base branch' : ''
  return [
    `${reason}: ${ciWords(state)}${conflict}`,
    testedWords(position, steps, state),
    state.prUrl
  ]
    .filter(Boolean)
    .join('. ')
}

const isJudgeable = (state: GithubState): state is OpenPull =>
  state.prNumber !== null && state.head !== null && state.review !== null

const count = (number: number, one: string) => `${number} ${one}${number === 1 ? '' : 's'}`

/** Data for the next agent: its words come from whoever may write on the pull request. */
function noteOf({ review, head }: OpenPull): string {
  const parts = [
    ...(review.failed.length > 0
      ? [
          `Checks that failed on commit ${head}:\n${review.failed.map((name) => `- ${name}`).join('\n')}`
        ]
      : []),
    ...(review.conflicting ? ['The branch conflicts with its base branch.'] : []),
    ...review.changes.map(({ author, body }) => `Changes requested by ${author}:\n${body}`),
    ...(review.threads?.first ?? []).map(
      ({ id, author, path, body }) =>
        `Open review thread ${id ? `${id} ` : ''}by ${author} on ${path}:\n${body}`
    )
  ]
  return cleanReport(parts.join('\n\n'), NOTE_CHARS)
}

function judgeReview(pull: OpenPull, { passedOn, reviewer }: Look): GithubVerdict {
  const { review, prNumber } = pull
  const name = `pull request #${prNumber}`
  if (!ciFinished(pull)) {
    return { kind: 'wait', reason: `Waiting for CI on ${name}: ${ciWords(pull)}` }
  }
  if (!review.threads) {
    return { kind: 'wait', reason: `Waiting for GitHub to list the review threads of ${name}` }
  }
  const checkedAt = pull.checkedAt ?? ''
  const answers = reviewer && pendingAnswers(review, reviewer, checkedAt)
  if (answers) {
    return answers
  }
  const asked = review.changes.filter(({ id }) => !passedOn.has(id))
  const problems = [
    ...(review.failed.length > 0 ? ['CI failed'] : []),
    ...(review.checks === 0 && review.conflicting ? ['it conflicts with its base branch'] : []),
    ...(asked.length > 0 ? [`${count(asked.length, 'reviewer')} requested changes`] : []),
    ...(review.threads.open > 0
      ? [
          `${count(review.threads.open, 'review thread')} ${review.threads.open === 1 ? 'is' : 'are'} open`
        ]
      : [])
  ]
  if (problems.length > 0) {
    return {
      kind: 'failed',
      why: `found that ${problems.join(', ')}`,
      note: noteOf(pull),
      reviews: review.changes.map(({ id }) => id)
    }
  }
  const awaited =
    reviewer && awaitedReview(review, reviewer, { headSeenAt: pull.headSeenAt, checkedAt })
  if (awaited) {
    return awaited
  }
  if (review.changes.length > 0) {
    const reviewers = review.changes.map(({ author }) => author || 'a reviewer').join(', ')
    return { kind: 'wait', reason: reasonLine(`Waiting for ${reviewers} to review ${name} again`) }
  }
  return { kind: 'passed' }
}

function judge(look: Look & { state: GithubState }): GithubVerdict {
  const { state, position, steps, index } = look
  if (!hasPullRequest(state, position)) {
    return { kind: 'no-pull-request' }
  }
  if (state.prState === 'closed') {
    const reason = `pull request #${state.prNumber} was closed without merging`
    return { kind: 'closed', reason }
  }
  if (!isJudgeable(state)) {
    return { kind: 'wait', reason: 'Waiting for GitHub to show the last commit' }
  }
  const compared = comparedWithPass(state, position)
  if (compared === 'later' && ciFinished(state)) {
    return { kind: 'outdated', head: state.head }
  }
  if (index === mergeStepAt(steps)) {
    return { kind: 'wait', reason: mergeReason(state, position, steps) }
  }
  if (compared === 'not-shown-yet') {
    const reason = `Waiting for GitHub to show the last push on pull request #${state.prNumber}`
    return { kind: 'wait', reason }
  }
  return judgeReview(state, look)
}

/** What GitHub decides about a step that waits for it. Without a fresh answer that is nothing yet. */
export function githubVerdict(look: Look): GithubVerdict {
  const { state, position, steps, index, arrivedAt, now } = look
  const merged = mergeOf(state, position)
  if (merged) {
    return { kind: 'merged', merged }
  }
  const { checkedAt = null } = state ?? {}
  const atMerge = index === mergeStepAt(steps)
  const known = atMerge
    ? mergeReason(state, position, steps)
    : 'Waiting for GitHub to report on the pull request'
  if (elapsed(checkedAt ?? arrivedAt.toISOString(), now.toISOString()) >= SILENT_MS) {
    const since = checkedAt ? ` since ${checkedAt}` : ''
    return { kind: 'wait', reason: `${known}. GitHub has not answered${since}` }
  }
  if (!state || !checkedAt || Date.parse(checkedAt) <= arrivedAt.getTime()) {
    return { kind: 'wait', reason: known }
  }
  return judge({ ...look, state })
}
