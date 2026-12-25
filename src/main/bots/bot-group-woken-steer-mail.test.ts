// What a member sends from a turn (mail to another member, a worker, an answer) serves the room
// request that turn answers at the moment it sends: in a turn no message opened, a person post
// steered in takes over from its row on, as it does in a turn a person's post opened.
import { expect, it, vi } from 'vitest'
import type {
  AgentJournalItemBody,
  AgentJournalSubmission
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { botGroupTurnChain } from '../../shared/bots/groups/bot-group-turn-chain.test-fixture'
import { agentJournalSubmissionKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import { groupPeerScope, liveGroupOperation } from './bot-group-peer-requests'
import {
  STEER_SESSION,
  steeredTurnChat,
  wokenSteerRoom
} from './bot-group-woken-steer-room.test-fixture'
import { journalSubmission, ORCA_SEND } from './bot-journal-submission.test-fixture'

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
vi.mock('./hosts/bot-structured-host', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  requireStructuredHost: async () => ({ journalReads: async () => reads })
}))
const live = vi.hoisted(() => ({ turn: 'turn-1' }))
vi.mock(
  '../native-chat/agent-session-wire/host/structured-agent-session-registry',
  async (load) => ({
    ...(await load<Record<string, unknown>>()),
    getStructuredAgentSessionHost: () => ({
      currentWork: async () => ({ activeTurn: () => ({ item: { itemId: live.turn } }) }),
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
  live.turn = 'turn-1'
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

type Turn = { opened: 'person' | 'woken' | 'continue'; steered?: true }

/** The member's chat after turn 0, which `original` opened: each of `turns` in order, a person's
 *  turn opened by the post `next` and a steered one accepting the post `steer-1`. The last runs. */
function answeringRoom(turns: Turn[]) {
  const room = wokenSteerRoom()
  room.post('next')
  room.post('steer-1')
  const chain = botGroupTurnChain(['original'])
  const snapshot = { items: [...chain.items], submissions: [...chain.submissions] }
  turns.forEach(({ opened, steered }, index) => {
    const turnItemId = `turn-${index + 1}`
    const add = (itemId: string, body: AgentJournalItemBody) =>
      snapshot.items.push({
        itemId,
        sequence: snapshot.items.length + 1,
        revision: 1,
        observedAt: 30,
        turnScope: { kind: 'turn', turnItemId },
        body
      })
    const prompt = (itemId: string) =>
      add(itemId, { kind: 'message', role: 'user', blocks: [{ type: 'text', text: itemId }] })
    const send = (clientMessageId: string, rest: Partial<AgentJournalSubmission>) =>
      snapshot.submissions.push(journalSubmission({ clientMessageId, ...rest }))
    const clientMessageId = opened === 'person' ? 'next' : `continue-${index + 1}`
    const opener = opened === 'woken' ? turnItemId : agentJournalSubmissionKey(clientMessageId)
    if (opened !== 'woken') {
      prompt(opener)
      send(clientMessageId, {
        ...(opened === 'continue' ? ORCA_SEND : {}),
        answeredInTurn: { turnItemId, via: 'start' }
      })
    }
    add(turnItemId, {
      kind: 'turn',
      turnId: String(index + 1),
      state: index === turns.length - 1 ? 'running' : 'completed',
      userItemId: opener
    })
    if (steered) {
      send('steer-1', { answeredInTurn: { turnItemId, via: 'steer' } })
      prompt(agentJournalSubmissionKey('steer-1'))
    }
  })
  journal.chat = { snapshot }
  live.turn = `turn-${turns.length}`
  return room
}

const woken: Turn = { opened: 'woken' }
const wokenSteered: Turn = { opened: 'woken', steered: true }
const continued: Turn = { opened: 'continue' }

// Columns: where an answer to the older request and to the steered post's request shows, and where
// what the turn starts goes.
it.each<[string, Turn[], string, string, string]>([
  ['a person opened', [{ opened: 'person' }], 'next', 'next', 'next'],
  [
    'a person opened and steered',
    [{ opened: 'person', steered: true }],
    'steer-1',
    'steer-1',
    'steer-1'
  ],
  [
    'a person opened after a steered wake',
    [wokenSteered, { opened: 'person' }],
    'next',
    'next',
    'next'
  ],
  ['the member woke in', [woken], 'original', 'original', 'original'],
  ['a steered wake', [wokenSteered], 'original', 'steer-1', 'steer-1'],
  ['a wake after a steered wake', [wokenSteered, woken], 'original', 'steer-1', 'steer-1'],
  ['Orca continued in', [continued], 'original', 'original', 'original'],
  [
    'a steered continue',
    [{ opened: 'continue', steered: true }],
    'original',
    'original',
    'original'
  ],
  ['a continue after a steered wake', [wokenSteered, continued], 'original', 'steer-1', 'steer-1'],
  [
    'a continue after a steered wake and a wake',
    [wokenSteered, woken, continued],
    'original',
    'steer-1',
    'steer-1'
  ]
])('keeps an answer on its request from a turn %s', async (_, turns, older, steered, work) => {
  const { groups } = answeringRoom(turns)
  expect(await groups.answerTurn(STEER_SESSION, 'Done.', 'original')).toBe(older)
  expect(await groups.answerTurn(STEER_SESSION, 'Done.', 'steer-1')).toBe(steered)
  expect(await liveGroupOperation(groups, STEER_SESSION)).toBe(work)
})
