// What agents wrote for their owner in the inbox fixtures: two on this computer, one on a paired server.
import type { OwnerMessage } from '#shared/owner-messages/owner-message'
import { LOCAL_OWNER_MESSAGE_HOST, type OwnerMessageHost } from '../inbox/owner-message-hosts'
import type { HostedOwnerMessage } from '../inbox/owner-messages'

const MIN = 60_000

const OPEN = {
  state: 'open',
  revision: 1,
  closedAt: null,
  closedBy: null,
  answerText: null,
  closeNote: null
} as const

/** A paired server the owner named Studio Mac. */
export const STUDIO_HOST: OwnerMessageHost = {
  hostId: 'runtime:studio',
  target: { kind: 'environment', environmentId: 'studio' },
  name: 'Studio Mac'
}

/** `askerPaneKey`: the open agent pane that asked the question. */
export function fixtureOwnerMessages(askerPaneKey: string, now: number): HostedOwnerMessage[] {
  const local: OwnerMessage[] = [
    {
      ...OPEN,
      id: 'question_1',
      kind: 'question',
      worktreeId: 'wt',
      paneKey: askerPaneKey,
      orcaSessionId: null,
      title: 'Merge the relay fix without a Windows check?',
      body: 'The fix passes on macOS and Linux. The Windows machine is down until Monday.\n\n- **Merge now:** users get the fix today; a Windows problem would show up only after release.\n- **Wait:** the release moves to Tuesday.\n\nI suggest waiting.',
      createdAt: now - 2 * MIN,
      updatedAt: now - 2 * MIN,
      replies: { options: [{ label: 'Merge now' }, { label: 'Wait for Monday' }], recommended: 1 },
      agent: 'claude',
      model: 'claude-opus-5-5'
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
      agent: 'codex',
      model: null
    }
  ]
  return [
    ...local.map((message) => ({ host: LOCAL_OWNER_MESSAGE_HOST, message })),
    {
      host: STUDIO_HOST,
      // The same id as this computer's note: ids are per computer, so it is a row of its own.
      message: {
        ...OPEN,
        id: 'note_1',
        kind: 'note',
        worktreeId: null,
        paneKey: null,
        orcaSessionId: null,
        title: 'The GPU benchmark finished',
        body: 'Results are in `bench/results.md`. The new kernel is 18% faster.',
        createdAt: now - 9 * MIN,
        updatedAt: now - 9 * MIN,
        replies: null,
        agent: 'claude',
        model: null
      }
    }
  ]
}
