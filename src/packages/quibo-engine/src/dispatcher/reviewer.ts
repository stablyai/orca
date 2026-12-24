import type { PullRequestReview, Reviewer, TicketEvent } from '../contracts'
import type { Position } from './position'
import { cleanReport } from './stop-report'

const MINUTE_MS = 60_000
export const DEFAULT_WAIT_MINUTES = 15
const ANSWER_CHARS = 2_000

export const ASKED = 'review.asked'
/** What an agent answered, not yet on GitHub. */
export const ANSWERS = 'review.answers'
export const POSTED = 'review.answered'

export type ThreadAnswer = { thread: string; body: string }
export type ReviewerLook = Reviewer & {
  /** When the reviewer was asked about the last commit. */
  askedAt: string | null
  /** Written by an agent and not posted yet. */
  answers: ThreadAnswer[]
  postedAt: string | null
}
export type ReviewerVerdict =
  | { kind: 'wait'; reason: string }
  | { kind: 'ask' }
  | { kind: 'answer'; answers: (ThreadAnswer & { author: string })[] }
  | { kind: 'silent'; reason: string }

/** GitHub writes a bot's name with and without the suffix. */
const plain = (login: string) => login.toLowerCase().replace(/\[bot\]$/, '')
const isReviewer = ({ login }: Reviewer, author: string) => plain(author) === plain(login)

const since = (from: string | null, to: string) => (from ? Date.parse(to) - Date.parse(from) : 0)

/** The reviewer's open threads. A person's never count: only that person may close them. */
export const reviewerThreads = (
  threads: PullRequestReview['threads'],
  reviewer: Reviewer | undefined
) =>
  (threads?.first ?? []).flatMap(({ id, bot, author }) =>
    id && bot && reviewer && isReviewer(reviewer, author) ? [{ id, author }] : []
  )

/** What the ticket's history says about the reviewer and this commit. */
export function reviewerLook(
  reviewer: Reviewer,
  history: TicketEvent[],
  { reopens }: Position,
  head: string | null
): ReviewerLook {
  const answers = new Map<string, string>()
  let askedAt: string | null = null
  let postedAt: string | null = null
  for (const { type, data } of history) {
    if (type === ANSWERS && Array.isArray(data.answers)) {
      for (const { thread, body } of data.answers) {
        answers.set(String(thread), String(body))
      }
    } else if (type === POSTED) {
      answers.delete(String(data.thread))
      postedAt = String(data.at)
    } else if (type === ASKED && data.commit === head && data.reopens === reopens) {
      // A ticket its owner reopened asks again.
      askedAt = String(data.at)
    }
  }
  return {
    ...reviewer,
    askedAt,
    postedAt,
    answers: [...answers].map(([thread, body]) => ({ thread, body }))
  }
}

/** Answers that still have to go to GitHub, before anything there is judged. */
export function pendingAnswers(
  { threads }: PullRequestReview,
  look: ReviewerLook,
  checkedAt: string
): ReviewerVerdict | null {
  const open = reviewerThreads(threads, look)
  const answers = look.answers.flatMap(({ thread, body }) => {
    const author = open.find(({ id }) => id === thread)?.author
    return author ? [{ thread, body, author }] : []
  })
  if (answers.length > 0) {
    return { kind: 'answer', answers }
  }
  return look.postedAt && Date.parse(checkedAt) <= Date.parse(look.postedAt)
    ? { kind: 'wait', reason: 'Waiting for GitHub to show the answers in the review threads' }
    : null
}

/** Null once the reviewer has reviewed the last commit and asks for no changes. */
export function awaitedReview(
  { reviewed = [], changes }: PullRequestReview,
  look: ReviewerLook,
  { headSeenAt, checkedAt }: { headSeenAt: string | null; checkedAt: string }
): ReviewerVerdict | null {
  const isTheirs = (author: string) => isReviewer(look, author)
  if (reviewed.some(isTheirs) && !changes.some(({ author }) => isTheirs(author))) {
    return null
  }
  const wait = (look.waitMinutes ?? DEFAULT_WAIT_MINUTES) * MINUTE_MS
  const reason = `Waiting for ${look.login} to review the last commit`
  if (!look.askedAt) {
    // Most reviewers start by themselves after a push.
    return since(headSeenAt, checkedAt) < wait ? { kind: 'wait', reason } : { kind: 'ask' }
  }
  return since(look.askedAt, checkedAt) < wait
    ? { kind: 'wait', reason: `${reason}, asked at ${look.askedAt}` }
    : {
        kind: 'silent',
        reason: `${look.login} did not review the last commit after it was asked. Reopen the ticket to ask again, or merge on GitHub`
      }
}

/** One `THREAD <id>: <text>` line per thread, only for threads the agent was given. */
export function readAnswers(summary: string, threads: readonly string[]): ThreadAnswer[] {
  const answers = new Map<string, string>()
  for (const [, thread, body] of summary.matchAll(/^[\s>*-]*THREAD (\S+): *(.+)$/gm)) {
    const text = cleanReport(body, ANSWER_CHARS)
    if (threads.includes(thread) && text) {
      answers.set(thread, text)
    }
  }
  return [...answers].map(([thread, body]) => ({ thread, body }))
}

export const answerSection = (threads: readonly string[]): string =>
  `A review bot opened these threads: ${threads.join(', ')}. Handle each one: fix it, or decide
why it does not apply. You cannot answer on GitHub yourself. End your last message with one line per
thread, and Quibo posts it as the reply and resolves the thread:

THREAD <id>: <what you changed, or why nothing has to change>

Leave a thread out if it needs a person to decide.`
