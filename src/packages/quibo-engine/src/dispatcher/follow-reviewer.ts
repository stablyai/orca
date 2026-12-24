import { EngineError, type EngineContext, type Reviewer } from '../contracts'
import type { GithubState } from '../tickets/ticket-facts'
import type { ClaimedRun } from './claimed-run'
import type { Position } from './position'
import { ASKED, POSTED, reviewerLook, type ReviewerLook, type ReviewerVerdict } from './reviewer'
import type { Outage } from './through-outage'

const MAX_FAILURES = 3

type Writes = Extract<ReviewerVerdict, { kind: 'ask' | 'answer' }>
type Gate = {
  position: Position
  online: Outage
  held: <T>(write: () => Promise<T>) => Promise<T | false>
}

/** Asks the step's reviewer and posts the agent's answers, at most once per read of GitHub. */
export function createReviewerFollower(
  context: EngineContext,
  { actor, ticket, project, messages }: ClaimedRun,
  reviewer: Reviewer,
  step: string,
  { position, online, held }: Gate
) {
  let known: { checkedAt: string | null; look: ReviewerLook } | null = null
  let failedAt: string | null = null
  let failures = 0

  /** Kept on the ticket, so a restarted engine does not write twice. */
  const record = (type: string, text: string, data: Record<string, unknown>) =>
    held(async () => {
      const at = context.clock.now().toISOString()
      const event = { ticketId: ticket.id, author: actor, type, data: { text, step, at, ...data } }
      await context.db.transaction((tx) => context.events.append(tx, event))
      return true
    })

  async function send(state: GithubState, verdict: Writes): Promise<boolean> {
    const { prNumber, branch, head } = state
    if (!project.repo || prNumber === null || !branch) {
      return false
    }
    const pull = { ticketId: ticket.id, repo: project.repo, branch, number: prNumber }
    if (verdict.kind === 'ask') {
      if (!(await messages.comment(pull, reviewer.ask))) {
        return false
      }
      const text = `Asked ${reviewer.login} to review commit ${head?.slice(0, 12)}`
      await record(ASKED, text, { commit: head, reopens: position.reopens })
      return true
    }
    for (const { thread, author, body } of verdict.answers) {
      if (!(await messages.answerThread(pull, { id: thread, author }, body))) {
        return false
      }
      await record(POSTED, `Answered a review thread of ${author}: ${body}`, { thread })
    }
    return true
  }

  return {
    async look({ checkedAt, head }: GithubState): Promise<ReviewerLook> {
      if (!known || known.checkedAt !== checkedAt) {
        const history = await online(() => context.tickets.history(actor, ticket.id))
        known = { checkedAt, look: reviewerLook(reviewer, history, position, head) }
      }
      return known.look
    },

    async write(
      state: GithubState,
      verdict: Writes
    ): Promise<Extract<ReviewerVerdict, { kind: 'wait' | 'silent' }>> {
      const failed = `Quibo could not write to ${reviewer.login} on GitHub`
      if (failedAt !== null && failedAt === state.checkedAt) {
        return { kind: 'wait', reason: failed }
      }
      try {
        if (await send(state, verdict)) {
          failures = 0
          return { kind: 'wait', reason: `Waiting for ${reviewer.login} to answer on GitHub` }
        }
        failures += 1
      } catch (error) {
        // Quibo is closed on this computer: nothing was refused, so this may go on for long.
        if (!(error instanceof EngineError && error.code === 'offline')) {
          throw error
        }
      } finally {
        known = null
      }
      failedAt = state.checkedAt
      return { kind: failures < MAX_FAILURES ? 'wait' : 'silent', reason: failed }
    }
  }
}
