import type { OwnerMessage } from '#shared/owner-messages/owner-message'

const MIN = 60_000

const OPEN = {
  state: 'open',
  revision: 1,
  closedAt: null,
  closedBy: null,
  answerText: null
} as const

/** An agent's question with quick replies and its note, as the owner's list returns them. */
export function fixtureOwnerMessages(now: number, questionPaneKey: string): OwnerMessage[] {
  return [
    {
      ...OPEN,
      id: 'question_1',
      kind: 'question',
      worktreeId: 'wt',
      paneKey: questionPaneKey,
      orcaSessionId: null,
      title: 'Merge the relay fix without a Windows check?',
      body: 'The fix passes on macOS and Linux. The Windows machine is down until Monday.\n\n- **Merge now:** users get the fix today; a Windows problem would show up only after release.\n- **Wait:** the release moves to Tuesday.\n\nI suggest waiting.',
      createdAt: now - 2 * MIN,
      updatedAt: now - 2 * MIN,
      replies: { options: [{ label: 'Merge now' }, { label: 'Wait for Monday' }], recommended: 1 },
      closeNote: null
    },
    {
      ...OPEN,
      id: 'note_1',
      kind: 'note',
      worktreeId: null,
      paneKey: null,
      orcaSessionId: null,
      title: 'The nightly export works again',
      body: 'The access token had expired. I renewed it and re-ran the three missed exports, so no data is missing.',
      createdAt: now - 18 * MIN,
      updatedAt: now - 18 * MIN,
      replies: null,
      closeNote: null
    }
  ]
}
