// What a member sends from a turn (mail to another member, a worker, an answer) serves the room
// request that turn answers at the moment it sends: in a turn no message opened, a person post
// steered in takes over from its row on, as it does in a turn a person's post opened.
import { expect, it, vi } from 'vitest'
import { agentJournalSubmissionKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import { groupPeerScope, liveGroupOperation } from './bot-group-peer-requests'
import {
  STEER_SESSION,
  steeredTurnChat,
  wokenSteerRoom
} from './bot-group-woken-steer-room.test-fixture'

const journal = vi.hoisted((): { chat: ReturnType<typeof steeredTurnChat> | null } => ({
  chat: null
}))
const reads = vi.hoisted(() => ({
  operationWindow: async () => ({ snapshot: journal.chat?.snapshot, complete: true }),
  acceptedSendOfRow: async (rowId: string) =>
    journal.chat?.snapshot.submissions.find(
      (submission) => agentJournalSubmissionKey(submission.clientMessageId) === rowId
    ) ?? null
}))
vi.mock('./bot-structured-host', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  requireStructuredHost: async () => ({ journalReads: async () => reads })
}))
vi.mock(
  '../native-chat/agent-session-wire/host/structured-agent-session-registry',
  async (load) => ({
    ...(await load<Record<string, unknown>>()),
    getStructuredAgentSessionHost: () => ({
      currentWork: async () => ({ activeTurn: () => ({ item: { itemId: 'turn-1' } }) }),
      journalReads: async () => reads
    })
  })
)

type Opener = 'person' | 'mail' | 'woken'
type Steer = 'none' | 'person' | 'bot' | 'two'
type Sent = '-' | 'before' | 'after' | 'between'

/** The room and member chat of one case: the turn's opener, what steered in, and how many of
 *  those posts the turn had accepted when the member sent. */
function sendingCase(opener: Opener, steer: Steer, sent: Sent) {
  const room = wokenSteerRoom()
  const { post } = room
  const openerId = opener === 'person' ? 'opener' : opener === 'mail' ? 'mail-line' : null
  if (opener === 'person') {
    post('opener')
  } else if (opener === 'mail') {
    post('mail-line', { kind: 'bot', id: 'bot-1', name: 'Bob' }, 'original')
  }
  const steers =
    steer === 'none'
      ? []
      : steer === 'bot'
        ? [post('bob-post', { kind: 'bot', id: 'bot-1', name: 'Bob' }).id]
        : steer === 'person'
          ? [post('steer-1').id]
          : [post('steer-1').id, post('steer-2').id]
  const accepted = sent === 'after' ? steers.length : sent === 'between' ? 1 : 0
  journal.chat = steeredTurnChat(
    [],
    steers.slice(0, accepted).map((id) => ({ post: id })),
    openerId
  )
  // The send's root row: the turn's own opener, or for a woken turn the turn before it.
  const rootItemId = agentJournalSubmissionKey(openerId ?? 'original')
  const scope = () =>
    groupPeerScope(room.groups, STEER_SESSION, 'bot-1', { rootItemId, turnItemId: 'turn-1' })
  return { ...room, scope }
}

it.each([
  [1, 'person', 'none', '-', 'opener', 'opener'],
  [2, 'person', 'person', 'before', 'opener', 'opener'],
  [3, 'person', 'person', 'after', 'steer-1', 'steer-1'],
  [4, 'person', 'bot', 'before', 'opener', 'opener'],
  [5, 'person', 'bot', 'after', 'opener', 'opener'],
  [6, 'person', 'two', 'before', 'opener', 'opener'],
  [7, 'person', 'two', 'after', 'steer-2', 'steer-2'],
  [8, 'mail', 'none', '-', 'mail-line', 'original'],
  [9, 'mail', 'person', 'before', 'mail-line', 'original'],
  [10, 'mail', 'person', 'after', 'mail-line', 'original'],
  [11, 'mail', 'bot', 'before', 'mail-line', 'original'],
  [12, 'mail', 'bot', 'after', 'mail-line', 'original'],
  [13, 'mail', 'two', 'before', 'mail-line', 'original'],
  [14, 'mail', 'two', 'after', 'mail-line', 'original'],
  [15, 'woken', 'none', '-', 'original', 'original'],
  [16, 'woken', 'person', 'before', 'original', 'original'],
  [17, 'woken', 'person', 'after', 'steer-1', 'steer-1'],
  [18, 'woken', 'bot', 'before', 'original', 'original'],
  [19, 'woken', 'bot', 'after', 'original', 'original'],
  [20, 'woken', 'two', 'before', 'original', 'original'],
  [21, 'woken', 'two', 'after', 'steer-2', 'steer-2'],
  [21, 'woken', 'two', 'between', 'steer-1', 'steer-1']
] as const)(
  'case %i: a turn %s opened, %s steered in, sent %s, serves %s',
  async (_, opener, steer, sent, operationId, rootRequestId) => {
    const { groups, scope } = sendingCase(opener, steer, sent)
    expect(await scope()).toMatchObject({ operationId, rootRequestId })
    // A worker it starts and an answer it gives show on the same request.
    expect(await liveGroupOperation(groups, STEER_SESSION)).toBe(operationId)
  }
)

it('lets mail through after a steer into a woken turn once a person stopped the request before', async () => {
  const { scope, stopThrough } = sendingCase('woken', 'person', 'after')
  stopThrough('original')
  expect(await scope()).toMatchObject({ operationId: 'steer-1', rootRequestId: 'steer-1' })
})

it('stops mail after a steer into a woken turn once a person stopped that post', async () => {
  const { scope, stopThrough } = sendingCase('woken', 'person', 'after')
  stopThrough('steer-1')
  await expect(scope()).rejects.toThrow('The original group request is stopped')
})

it('stops mail sent before a steer into a woken turn once the request before was stopped', async () => {
  const { scope, stopThrough } = sendingCase('woken', 'person', 'before')
  stopThrough('original')
  await expect(scope()).rejects.toThrow('The original group request is stopped')
})

it.each([
  ['the request before the woken turn', 'original', 'original'],
  ['the post steered into it', 'steer-1', 'steer-1']
])(
  'shows an answer to a peer’s request under %s on that request',
  async (_, requestRoot, shownOn) => {
    const { groups } = sendingCase('woken', 'person', 'after')
    expect(await groups.answerTurn(STEER_SESSION, 'Done.', requestRoot)).toBe(shownOn)
  }
)
