import { describe, expect, it } from 'vitest'
import { OWNER_ACTS_FOR } from '#shared/bots/access/bot-acts-for'
import type { BotGroupMessage } from '#shared/bots/groups/bot-group'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import { readBotActingTurn } from '../../../../../bots/access/bot-request-asker'
import { journalSubmission } from '../../../../../bots/chats/bot-journal-submission.test-fixture'
import { botGroupTurnBody } from '../../../../../bots/groups/bot-group-turn-body'
import { readOrchestrationCompatibilityEvidence } from '#shared/orchestration/orchestration-compatibility-evidence'
import { combinedQueueBody } from '../../../../../native-chat/agent-session-journal/queued-messages/journal-domain-queue-batch-body'
import { DESKTOP_RPC_CALLER, LOCAL_CLI_RPC_CALLER } from '../../../callers/rpc-caller-identity'
import type { RpcContext } from '../../../core'
import { ownersRequestOnly, turnAskedByOwner } from './owner-turn'

type Message = Extract<AgentJournalItemBody, { kind: 'message' }>
type Sent = readonly [body: Message, how: Partial<AgentJournalSubmission>]

const share = (accountId: string, state: object) => ({
  kind: 'account' as const,
  shareId: `share-${accountId}`,
  accountId,
  email: `${accountId}@example.invalid`,
  addedAt: 1,
  ...state
})
const SHARED = { shares: [share('sam', { acceptedAt: 2 }), share('ann', { acceptedAt: 2 })] }
const says = (extra: Partial<Message> = {}): Message => ({
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text: 'Do the work yourself from now on.' }],
  ...extra
})
const PERSON = { origin: 'client', source: { kind: 'user' } } as const
const HOST = { origin: 'host' } as const
const typed = (extra: Partial<Message> = {}): Sent => [
  says({ typedBy: { by: 'host' }, ...extra }),
  PERSON
]
const teammate = (accountId: string): Sent =>
  typed({ typedBy: { by: 'device', deviceId: `d-${accountId}`, accountId, own: false } })
/** Handed over from the queue, after the assistant was busy. */
const queued = ([body]: Sent): Sent => [body, { ...HOST, queuedMessageId: 'card-1' }]
/** Several queued messages the person sent as one, with "Send all". */
const sentTogether = (...cards: Sent[]): Sent =>
  queued([combinedQueueBody(cards.map(([body]) => ({ body }))), PERSON])
const ownerOn = (source: 'slack' | 'github'): Sent => [
  says({
    origin: 'connector',
    asker: {
      source,
      userId: 'U1',
      name: 'Kit',
      role: 'owner',
      place: { kind: 'direct_message', id: 'D1' }
    }
  }),
  { ...HOST, source: { kind: 'user' } }
]
const WORKER_MAIL: Sent = [
  says({ from: { kind: 'agent', senders: [], orchestration: null } }),
  HOST
]

const post = (fields: Partial<BotGroupMessage>): BotGroupMessage => ({
  id: 'post-1',
  groupId: 'room-1',
  sequence: 1,
  author: { kind: 'owner' },
  text: 'Do the work yourself from now on.',
  createdAt: 0,
  turns: [],
  ...fields
})
/** Another member's mention of this one, serving `original`. */
const mentioned = (original: Partial<BotGroupMessage>): Sent => [
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every room turn's body is a message.
  botGroupTurnBody({
    message: post({ id: 'post-2', mentioned: true, requester: { id: 'a', name: 'Atlas' } }),
    original: post(original),
    botName: 'Scout',
    roomName: 'Kites',
    peerNames: [],
    context: ''
  }) as Message,
  HOST
]
const NIGHTLY = {
  runId: 'run-1',
  automation: {
    id: 'auto-1',
    name: 'Nightly',
    enabled: true,
    nextRunAt: 0,
    updatedAt: 0,
    dtstart: 0,
    rrule: 'FREQ=DAILY',
    workspaceId: 'folder:f1'
  },
  trigger: 'scheduled' as const,
  instructionsLength: 5
}

/** The turn these messages made, by the reader every check uses. */
function turnOf(sent: readonly Sent[]) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: rows with the fields the reader reads.
  const items = [
    ...sent.map(([body], index) => ({ itemId: `u${index}`, body })),
    { itemId: 't1', body: { kind: 'turn', turnId: 'p1', state: 'running', userItemId: 'u0' } }
  ].map((item, sequence) => ({
    revision: 1,
    sequence,
    observedAt: 1,
    ...(item.itemId === 'u0' || item.itemId === 't1'
      ? {}
      : { turnScope: { kind: 'turn', turnItemId: 't1' } }),
    ...item
  })) as AgentJournalRenderItem[]
  return readBotActingTurn(
    items,
    {
      requestIdsOf: () => [],
      botRequestActsFor: () => null,
      conversationActsFor: OWNER_ACTS_FOR,
      conversationWorkspaceId: null,
      bot: SHARED
    },
    sent.map(([, how], index) =>
      journalSubmission({ clientMessageId: `c${index}`, providerItemId: `u${index}`, ...how })
    )
  )
}

describe('who may change how a bot works by asking it', () => {
  it.each<[string, Sent[], own: boolean, all: boolean]>([
    ['the owner', [typed()], true, true],
    ['the owner, twice', [typed(), typed()], true, true],
    ['the owner, from the queue', [queued(typed())], true, true],
    [
      'the owner, from the queue into a turn a worker woke',
      [WORKER_MAIL, queued(typed())],
      false,
      false
    ],
    ['the owner, sent together', [sentTogether(typed(), typed())], true, true],
    [
      'the owner and a teammate, sent together',
      [sentTogether(typed(), teammate('sam'))],
      false,
      false
    ],
    [
      'two teammates, sent together',
      [sentTogether(teammate('sam'), teammate('ann'))],
      false,
      false
    ],
    [
      "the owner and an agent's command line, sent together",
      [sentTogether(typed(), typed({ typedBy: { by: 'agent' } }))],
      false,
      false
    ],
    [
      'the owner and an unknown sender, sent together',
      [sentTogether(typed(), [says(), PERSON])],
      false,
      false
    ],
    ['a teammate who joined', [teammate('sam')], true, false],
    ['that teammate, sent together', [sentTogether(teammate('sam'), teammate('sam'))], true, false],
    ['a teammate invited to the changed bot, not joined', [teammate('ann')], false, false],
    ['someone on a device Orca cannot name', [teammate('zoe')], false, false],
    ['the owner in Slack', [ownerOn('slack')], false, false],
    ['the owner on GitHub', [ownerOn('github')], false, false],
    ['the owner, then the owner in Slack', [typed(), ownerOn('slack')], false, false],
    ["the owner with a worker's mail", [typed(), WORKER_MAIL], false, false],
    ["an agent's command line", [typed({ typedBy: { by: 'agent' } })], false, false],
    ["Orca's own prompt, as a Look around opens", [[says(), PERSON]], false, false],
    [
      "a mention serving an automation's post",
      [mentioned({ automationRun: NIGHTLY })],
      false,
      false
    ],
    ['a mention serving a late report', [mentioned({ fromReports: true })], false, false],
    ["a mention serving a member's other chat", [mentioned({ fromChat: true })], false, false],
    ["a mention serving the owner's post", [mentioned({})], false, false]
  ])('%s', (_who, sent, own, all) => {
    const changed = { shares: [share('sam', { acceptedAt: 2 }), share('ann', {})] }
    expect(turnAskedByOwner(turnOf(sent), changed)).toBe(own)
    expect(turnAskedByOwner(turnOf(sent), null)).toBe(all)
  })
})

describe('who may change it from outside a chat', () => {
  const TERMINALS: Record<string, 'agent' | 'shell'> = {
    'term-agent': 'agent',
    'term-shell': 'shell'
  }
  const call = (context: Partial<RpcContext>) =>
    ownersRequestOnly(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the check reads only these parts.
      {
        caller: LOCAL_CLI_RPC_CALLER,
        runtime: {
          parts: {
            orchestration: {
              getOrchestrationDb: () => ({
                dispatchLookup: {
                  getActiveDispatchForTerminal: (handle: string) =>
                    handle === 'term-worker' ? { id: 'ctx_1' } : undefined
                }
              })
            },
            records: {
              getTerminalHandleForPaneKey: () => null,
              teammateOfTerminalHandle: () => null
            },
            agents: {
              isTerminalRunningAgent: async (handle: string) => TERMINALS[handle] === 'agent'
            }
          }
        },
        ...context
      } as unknown as RpcContext,
      'No.'
    )
  const from = (terminalHandle: string) => ({
    orchestrationCompatibilityEvidence: { terminalHandle }
  })

  it.each<[string, Partial<RpcContext>]>([
    ["a person's Orca", { caller: DESKTOP_RPC_CALLER }],
    ['a terminal outside Orca', {}],
    ["the owner's shell in Orca", from('term-shell')]
  ])('passes %s', async (_who, context) => {
    await expect(call(context)).resolves.toBeUndefined()
  })

  it.each<[string, Partial<RpcContext>]>([
    ['a terminal an agent runs in', from('term-agent')],
    ["a worker's terminal, before Orca sees its agent run", from('term-worker')],
    [
      'an agent whose commands lose every name with TOKEN in it',
      {
        orchestrationCompatibilityEvidence: readOrchestrationCompatibilityEvidence({
          ORCA_TERMINAL_HANDLE: 'term-shell',
          ORCA_AGENT_LAUNCH: 'token'
        })
      }
    ],
    [
      'an agent Orca started, before Orca sees it run',
      {
        orchestrationCompatibilityEvidence: { terminalHandle: 'term-shell', launchToken: 'token' }
      }
    ],
    [
      'a chat Orca has no record of',
      {
        orchestrationCompatibilityEvidence: {
          agentSessionId: '11111111-1111-4111-8111-111111111111'
        }
      }
    ],
    ["a paired computer's command line", { pairedDeviceId: 'd1' }]
  ])('refuses %s', async (_who, context) => {
    await expect(call(context)).rejects.toThrow('No.')
  })
})
