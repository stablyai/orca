// Synthetic Inbox questions across several days, for the card layout fixture.
import type { QuestionEntry } from '../../../../shared/owner-inbox/owner-inbox-entry'

const HOUR = 3_600_000
const DAY = 24 * HOUR
// Today at 11:40, then whole days back, so each day keeps its heading whatever the hour of the shot.
const today = new Date()
const NOON = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 11, 40).getTime()
const at = (daysBack: number, hours = 0): number => NOON - daysBack * DAY + hours * HOUR

const questionEntry = (
  fields: Partial<QuestionEntry> & Pick<QuestionEntry, 'id' | 'title'>
): QuestionEntry => ({
  kind: 'question',
  state: 'open',
  worktreeId: null,
  paneKey: null,
  orcaSessionId: null,
  body: '',
  createdAt: at(0),
  updatedAt: at(0),
  closedAt: null,
  closedBy: null,
  revision: 1,
  ask: null,
  answerText: null,
  closeNote: null,
  ...fields
})

export const withOptions = questionEntry({
  id: 'question-options',
  title: 'Which region should the new database go to?',
  body: '**Latency** matters more than cost here.\n\n- `eu-west` is closest to most users\n- `us-east` is cheaper by a third',
  ask: {
    questions: [
      {
        prompt: 'Which region should the new database go to?',
        options: [{ label: 'eu-west' }, { label: 'us-east' }],
        recommended: 0
      }
    ]
  },
  agent: 'claude',
  model: 'claude-opus-5-5',
  createdAt: at(0, -3)
})

export const freeText = questionEntry({
  id: 'question-free-text',
  title: 'What should the retry limit be for the webhook sender?',
  body: 'It retries forever today, and the queue fills up when a customer endpoint is down.',
  agent: 'codex',
  model: 'gpt-5',
  createdAt: at(1, 3)
})

export const longTitle = questionEntry({
  id: 'question-long-title',
  title:
    'The staging certificate expires on Friday and the renewal job failed twice with the same DNS error; should I switch the challenge type?',
  body: 'The log is at /Users/sam/work/infra/logs/renew-2026.12.log; the job retries at 06:00.',
  createdAt: at(3, 1)
})
