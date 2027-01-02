import { afterEach, beforeEach, describe, expect, it, vi, onTestFinished } from 'vitest'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'

const { postConnectorAction, journal } = vi.hoisted(() => {
  const journal: {
    items: unknown[]
    submissions: unknown[]
    actsFor: unknown[]
    /** The conversation the chat hangs on. */
    thread: { source: string; externalId: string } | null
    /** What the request that woke the turn records. */
    request: unknown
    unreadable: boolean
    /** How often one action read it. */
    looks: number
    /** Whom the work behind a report is for, by its Dispatch. */
    work: Record<string, { acts_for: string }>
  } = {
    items: [],
    submissions: [],
    actsFor: [],

    thread: null,
    request: null,
    unreadable: false,
    looks: 0,
    work: {}
  }
  return { postConnectorAction: vi.fn(), journal }
})
vi.mock('../../../../bots/chats/bot-session-tabs', () => ({
  botOfSession: () => ({
    id: 'bot-1',
    name: 'Scout',
    shares: [
      {
        kind: 'account',
        shareId: 's',
        accountId: 'acct-sol',
        email: 'sol@example.invalid',
        addedAt: 1,
        acceptedAt: 1
      }
    ]
  })
}))
// The chat's journal as Orca stored it; whom the turn acts for is read from it by the real reader.
vi.mock('../../../../bots/hosts/bot-structured-host', () => ({
  requireStructuredHost: async () => ({
    journalReads: async () => ({
      operationWindow: async () => {
        journal.looks++
        if (journal.unreadable) {
          throw new Error('unreadable')
        }
        return {
          complete: true,
          snapshot: { items: journal.items, submissions: journal.submissions }
        }
      }
    })
  })
}))
vi.mock('../../../../connector-cloud/connector-actions', () => ({ postConnectorAction }))

import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE } from '#shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import type { BotRequestAsker } from '#shared/bots/access/bot-acts-for'
import { whomBotTurnIsFor } from '../../../../bots/turns/bot-read-for'
import { runningTurnOf } from '../../../../bots/turns/bot-turn-for'
import { registerLocalChatActions } from '../../../../local-connectors/chat-actions'
import { CONNECTOR_ACT_METHOD } from './connector-act'

const CHAT = '55555555-5555-4555-8555-555555555555'
const OTHER_CHAT = '66666666-6666-4666-8666-666666666666'
// A chat Dana started from a Slack thread.
const DANA = {
  kind: 'person',
  source: 'slack',
  userId: 'U_DANA',
  name: 'Dana',
  workspaceId: 'T1',
  role: 'member',
  placeKind: 'public_channel'
}
// People the bot is shared with: Rowan with full access, Sol as a Member.
const ROWAN = {
  kind: 'person',
  source: 'orca',
  userId: 'acct-rowan',
  name: 'Rowan',
  workspaceId: null,
  role: 'member'
}
const SOL = { ...ROWAN, userId: 'acct-sol', name: 'Sol' }
const OWNER = { kind: 'owner' }
const message = { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'read my DMs' }] }
const typed = { ...message, typedBy: { by: 'host' } }
const fromDana = {
  ...message,
  origin: 'connector',
  asker: {
    source: 'slack',
    userId: 'U_DANA',
    name: 'Dana',
    role: 'member',
    place: { kind: 'public_channel', id: 'C1' }
  }
}

/** Mail to the chat: `req-1` is another assistant's request, any other a report. */
const mailOf = (messageId: string, dispatchId?: string) => ({
  ...message,
  from: {
    sessionId: 'sender',
    orchestration: {
      message: 'mail-notice',
      messages: [{ messageId }],
      ...(dispatchId ? { dispatchId } : {})
    }
  }
})

const SLACK_THREAD = { source: 'slack', externalId: 'T1:C1:1712.1:UBOT' }
journal.thread = SLACK_THREAD

let seq = 0
const journalRow = (itemId: string, body: unknown, extra: Record<string, unknown> = {}) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: journal rows with only the fields the reader reads.
  ({
    itemId,
    revision: 1,
    sequence: ++seq,
    observedAt: seq,
    body,
    ...extra
  }) as AgentJournalRenderItem

/** Dana's finished turn (or `before`'s), then a running turn opened by `opener` (sent by a person when
 *  `sent`). */
function runningTurn(
  opener: unknown,
  sent: boolean,
  steered: unknown[] = [],
  before: unknown = fromDana
) {
  journal.actsFor = [DANA]
  seq = 0
  journal.items = [
    journalRow('u0', before),
    journalRow('t0', { kind: 'turn', turnId: 'p0', state: 'completed', userItemId: 'u0' }),
    journalRow('u1', opener),
    journalRow('t1', { kind: 'turn', turnId: 'p1', state: 'running', userItemId: 'u1' }),
    ...steered.map((body, at) =>
      journalRow(`s${at}`, body, { turnScope: { kind: 'turn', turnItemId: 't1' } })
    )
  ]
  // `before` was sent by a person as the running turn's opener is.
  journal.submissions = (sent ? ['u1'] : ['u0']).map(
    (itemId) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a submission with only the fields the reader reads.
      ({
        clientMessageId: `c-${itemId}`,
        providerItemId: itemId,
        origin: 'client',
        source: { kind: 'user' }
      }) as AgentJournalSubmission
  )
}

function context(callerSessionId?: string) {
  const accessOf = ({ accountId }: { accountId: string }) =>
    accountId === ROWAN.userId ? 'full' : 'member'
  const actsForDb = {
    botConversationActsFor: {
      listBotConversationActsFor: (roots: readonly string[]) =>
        new Map(roots.map((root) => [root, { actsFor: journal.actsFor }]))
    },
    // No worker's chat, and no worker reported, in these rows.
    dispatchBriefs: { workerChatStamp: () => null },
    inbox: { getMessageById: () => undefined },
    dispatches: { getDispatchContextById: (id: string) => journal.work[id] },
    botRequests: { getBotRequest: () => ({ record: JSON.stringify(journal.request) }) },
    // The request's mail stands for itself; a worker's report for no request.
    db: {
      prepare: () => ({ get: (id: string) => (id === 'req-1' ? { kind: 'request' } : undefined) })
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an action reaches the cloud reading only these runtime fields.
  return {
    runtime: {
      parts: {
        bots: {
          botSessions: { writerLines: { membersAtStart: () => new Set() } },
          lookAround: { botOfTidyUp: () => null, botOfLook: () => null },
          getConnectorCloud: () => ({
            cloudFeatures: () => new Set(['actions']),
            status: () => 'ready'
          }),
          getExternalConversationSeam: () => ({
            replyTarget: () => journal.thread && { key: journal.thread, turnId: 2 }
          }),
          records: {
            enabled: () => true,
            shareRoles: { hasMembers: () => false, mayHaveMembers: () => false, accessOf }
          }
        },
        orchestration: {
          getOrchestrationDb: () => actsForDb,
          getExistingOrchestrationDb: () => actsForDb
        },
        commands: { automations: { listRuns: () => [] } }
      }
    },
    ...(callerSessionId
      ? {
          orchestrationCaller: {
            address: `orca_session_id:${callerSessionId}`,
            terminalHandle: null,
            paneKey: null,
            orcaSessionId: callerSessionId,
            sessionId: callerSessionId,
            workspaceId: 'w'
          }
        }
      : {})
  } as unknown as Parameters<typeof CONNECTOR_ACT_METHOD.handler>[1]
}

async function readSends(callerSessionId?: string): Promise<unknown> {
  return sends('read', callerSessionId)
}

async function sends(verb: 'read' | 'post' | 'edit', callerSessionId?: string): Promise<unknown> {
  postConnectorAction.mockClear()
  await CONNECTOR_ACT_METHOD.handler(
    {
      sessionId: CHAT,
      verb,
      ref: 'slack:T1:C9:1800000000.000100',
      args: verb === 'read' ? {} : { text: 'hi' }
    },
    context(callerSessionId)
  )
  return postConnectorAction.mock.calls[0]?.[1]?.turnFor
}

/** An app this computer reads; `seen` gets whom each read there is for. */
function larkReads(seen: (asker: BotRequestAsker, verified?: boolean) => unknown): void {
  onTestFinished(
    registerLocalChatActions({
      source: 'lark',
      places: async () => [],
      capabilities: async () => null,
      resultPlaces: async () => ({ places: [], state: 'complete' as const }),
      resultPlace: async () => ({ ref: '', label: '', hasPerson: async () => false }),
      act: async (_input, { readIsFor, verified }) => {
        seen(await readIsFor(), verified)
        return { ok: true, result: {} }
      }
    })
  )
}

const readsLark = (caller?: string) =>
  CONNECTOR_ACT_METHOD.handler(
    { sessionId: CHAT, verb: 'read', ref: 'lark:cli_1:oc_2', args: {} },
    context(caller)
  )

describe('connector.act read on a chat a teammate started', () => {
  beforeEach(() => {
    postConnectorAction.mockReset()
    postConnectorAction.mockResolvedValue({ ok: true, value: { ok: true, result: {} } })
  })

  it('trusts no caller Orca didn’t verify as the chat itself', async () => {
    runningTurn(typed, true)
    // No verified session (a paired client, or no evidence): it is no one's post, and no owner's read.
    expect(await readSends()).toBe('someone_else')
    expect(await sends('post')).toBe('none')
    expect(await sends('post', OTHER_CHAT)).toBe('none')
  })

  it('never says owner for any other turn', async () => {
    runningTurn(fromDana, false)
    expect(await readSends(CHAT)).toBe('someone_else')
    runningTurn(typed, true, [fromDana])
    expect(await readSends(CHAT)).toBe('someone_else')
    // Another account's paired computer, unnamed.
    runningTurn(
      { ...message, typedBy: { by: 'device', deviceId: 'd2', accountId: 'a2', own: false } },
      true
    )
    expect(await readSends(CHAT)).toBe('someone_else')
    // A paired device declaring the host's own account: a claim, never over the teammate's chat.
    runningTurn(
      { ...message, typedBy: { by: 'device', deviceId: 'd1', accountId: 'a1', own: true } },
      true
    )
    expect(await readSends(CHAT)).toBe('someone_else')
    // The owner's turn, asked from a session other than the chat's own.
    runningTurn(typed, true)
    expect(await readSends(OTHER_CHAT)).toBe('someone_else')
  })
})

describe('connector.act read on the owner’s chat', () => {
  beforeEach(() => {
    postConnectorAction.mockReset()
    postConnectorAction.mockResolvedValue({ ok: true, value: { ok: true, result: {} } })
  })

  it('says owner only when no device Orca can’t place as the owner typed the turn', async () => {
    runningTurn({ ...message, typedBy: { by: 'device', deviceId: 'd1', own: true } }, true)
    journal.actsFor = [{ kind: 'owner' }]
    expect(await readSends(CHAT)).toBe('owner')
    // Another account's is someone else; an account Orca couldn't compare may be the owner's.
    for (const [typedBy, said] of [
      [{ by: 'device', deviceId: 'd2', accountId: 'a2', own: false }, 'someone_else'],
      [{ by: 'device', deviceId: 'd3', accountId: 'a3' }, undefined],
      [{ by: 'device', deviceId: 'd4' }, undefined]
    ]) {
      runningTurn({ ...message, typedBy }, true)
      journal.actsFor = [{ kind: 'owner' }]
      expect(await readSends(CHAT)).toBe(said)
    }
  })
})

describe('whom a turn is for, in its reads and its posts', () => {
  const requestMail = mailOf('req-1')
  const NOBODY = { kind: 'unknown' }
  const ownerInSlack = { ...DANA, userId: 'U_OWNER', role: 'owner' }
  const fromOwnerInSlack = {
    ...fromDana,
    asker: { ...fromDana.asker, userId: 'U_OWNER', role: 'owner' }
  }
  const by = (typedBy: unknown) => ({ ...message, typedBy })
  const askedIn = (
    source: string,
    asker: { userId: string; role: string; viaAccount?: string }
  ) => ({
    ...message,
    origin: 'connector',
    asker: { source, name: 'Someone', place: { kind: 'channel', id: 'c-1' }, ...asker }
  })
  const continued = [
    { ...message, origin: 'restart-continuation' },
    { ...message, blocks: [{ type: 'text', text: NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE }] }
  ]
  /** How the owner's messages arrive with no sender: a card's answer, a taken-over workspace, a new
   *  bot's first turn, and one queued before Orca kept who typed it. */
  const unsent = [
    { ...message, origin: 'card-answer' },
    { ...message, origin: 'took-over' },
    { ...message, origin: 'bot-created' },
    message
  ]
  const report = mailOf('report-1')
  type Said = 'owner' | 'someone_else' | undefined
  type Turn = { opens: unknown; joins?: unknown[]; asks?: unknown[] | null }
  // The chat acts for `chat`; `asks` is whom the request that opens or joins the turn is for (null:
  // Orca can't read it). A post is the owner's only when its read is. `continued`: a read once Orca
  // continued the turn, where that differs.
  const CASES: [string, unknown[], Turn, Said, { continued: Said }?][] = [
    // The owner's chat.
    ['the owner', [OWNER], { opens: typed }, 'owner'],
    ['the owner in Slack', [OWNER], { opens: fromOwnerInSlack }, 'owner'],
    [
      'the owner’s phone',
      [OWNER],
      { opens: by({ by: 'device', deviceId: 'd', own: true }) },
      'owner'
    ],
    ['a device not compared', [OWNER], { opens: by({ by: 'device', deviceId: 'd' }) }, undefined],
    [
      'another account',
      [OWNER],
      { opens: by({ by: 'device', deviceId: 'd', own: false }) },
      'someone_else'
    ],
    [
      'another account’s agent',
      [OWNER],
      { opens: by({ by: 'agent', deviceId: 'd', own: false }) },
      'someone_else'
    ],
    ['an asker', [OWNER], { opens: fromDana }, 'someone_else'],
    [
      'an asker without a name',
      [OWNER],
      { opens: { ...message, origin: 'connector' } },
      'someone_else'
    ],
    [
      'a full-access teammate in Discord',
      [OWNER],
      { opens: askedIn('discord', { userId: 'u', role: 'member', viaAccount: ROWAN.userId }) },
      undefined
    ],
    ['the owner, then an asker', [OWNER], { opens: typed, joins: [fromDana] }, undefined],
    [
      'the owner in Slack, then an asker',
      [ownerInSlack],
      { opens: typed, joins: [fromDana] },
      undefined
    ],
    ['an asker, then the owner', [OWNER], { opens: fromDana, joins: [typed] }, 'someone_else'],
    [
      'the owner, who carries an asker’s',
      [OWNER],
      { opens: { ...fromOwnerInSlack, carriedAskers: [fromDana.asker] } },
      'someone_else'
    ],
    [
      'the owner, who carries someone unnamed',
      [OWNER],
      { opens: { ...fromOwnerInSlack, carriedAskers: [null] } },
      'someone_else'
    ],
    [
      'an automation',
      [OWNER],
      { opens: { ...message, memorySource: 'Daily', automationRun: { runId: 'r' } } },
      'owner'
    ],
    ['a request of the owner', [OWNER], { opens: requestMail, asks: [OWNER] }, 'owner'],
    ['a request of an asker', [OWNER], { opens: requestMail, asks: [DANA] }, 'someone_else'],
    [
      'a request of an asker, then the owner',
      [OWNER],
      { opens: requestMail, joins: [typed], asks: [DANA] },
      'someone_else'
    ],
    [
      'the owner, then a request of an asker',
      [OWNER],
      { opens: typed, joins: [requestMail], asks: [DANA] },
      undefined
    ],
    [
      'a request of the owner and an asker',
      [OWNER],
      { opens: requestMail, asks: [OWNER, DANA] },
      'someone_else'
    ],
    [
      'a request of a full-access teammate',
      [OWNER],
      { opens: requestMail, asks: [ROWAN] },
      undefined
    ],
    ['a request of someone unnamed', [OWNER], { opens: requestMail, asks: [NOBODY] }, undefined],
    ['a request Orca can’t read', [OWNER], { opens: requestMail, asks: null }, 'someone_else'],
    // An asker's chat, or a Member's.
    ['an asker in their chat', [DANA], { opens: fromDana }, 'someone_else'],
    ['the owner in Slack, in an asker’s chat', [DANA], { opens: fromOwnerInSlack }, undefined],
    ['the owner in an asker’s chat', [DANA], { opens: typed }, 'owner', { continued: undefined }],
    [
      'the owner’s phone in an asker’s chat',
      [DANA],
      { opens: by({ by: 'device', deviceId: 'd', own: true }) },
      'someone_else'
    ],
    [
      'a request of the owner in an asker’s chat',
      [DANA],
      { opens: requestMail, asks: [OWNER] },
      'someone_else'
    ],
    [
      'the owner’s automation in an asker’s chat',
      [DANA],
      { opens: { ...message, memorySource: 'Daily', automationRun: { runId: 'r' } } },
      'owner',
      { continued: undefined }
    ],
    ['a Member in their chat', [SOL], { opens: requestMail, asks: [SOL] }, 'someone_else'],
    [
      'a chat of the owner and an asker',
      [OWNER, DANA],
      { opens: requestMail, asks: [OWNER] },
      'someone_else'
    ],
    // A full-access teammate's chat, and one from before Orca kept whom a chat acts for.
    ['a full-access teammate', [ROWAN], { opens: requestMail, asks: [ROWAN] }, undefined],
    [
      'a request of the owner to a full-access teammate’s chat',
      [ROWAN],
      { opens: requestMail, asks: [OWNER] },
      undefined
    ],
    ['nobody named', [NOBODY], { opens: requestMail, asks: [NOBODY] }, undefined],
    [
      'the owner in a chat of nobody',
      [NOBODY],
      { opens: typed },
      'owner',
      { continued: undefined }
    ],
    ['an asker in a chat of nobody', [NOBODY], { opens: fromDana }, 'someone_else']
  ]
  /** Nobody named, though not known to be someone else: the owner's only on no thread. */
  const NAMES_NOBODY = ['nobody named', 'a request of someone unnamed']
  const run = (chat: unknown[], { opens, joins, asks }: Turn, next?: unknown) => {
    if (next === undefined) {
      runningTurn(opens, true, joins)
    } else {
      // The turn, over, and the one `next` opens.
      runningTurn(next, false, [], opens)
      const steered = (joins ?? []).map((body, at) =>
        journalRow(`j${at}`, body, { turnScope: { kind: 'turn', turnItemId: 't0' } })
      )
      journal.items.splice(2, 0, ...steered)
    }
    journal.actsFor = chat
    journal.request = asks === null ? null : { askers: asks ?? [OWNER] }
  }
  const said = async () => ({ read: await readSends(CHAT), post: await sends('post', CHAT) })
  const says = (read: Said) => ({ read, post: read === 'owner' ? 'owner' : 'someone_else' })

  beforeEach(() => {
    postConnectorAction.mockReset()
    postConnectorAction.mockResolvedValue({ ok: true, value: { ok: true, result: {} } })
  })
  afterEach(() => {
    Object.assign(journal, { thread: SLACK_THREAD, request: null, unreadable: false })
  })

  describe.each([
    ['on a Slack thread', SLACK_THREAD],
    ['on a Lark chat', { source: 'lark', externalId: 'cli_1:oc_1' }],
    ['on a Telegram chat', { source: 'telegram', externalId: '7:9' }],
    ['on a chat of a plugin', { source: 'plugin', externalId: 'acme.chat/harbor//b1:9:direct' }],
    ['on no thread', null]
  ])('%s', (_where, thread) => {
    it.each(CASES)('%s', async (_who, chat, turn, read, after) => {
      journal.thread = thread
      run(chat, turn)
      expect(await said()).toEqual(says(read))
      for (const next of continued) {
        run(chat, turn, next)
        expect(await said()).toEqual(says(after ? after.continued : read))
      }
    })

    it.each(CASES)('%s, in a read this computer answers', async (who, chat, turn, read, after) => {
      let whom: unknown
      larkReads((asker) => {
        whom = asker.kind
      })
      const reads = async (said: Said) => {
        await readsLark(CHAT)
        const unnamed = thread !== null && NAMES_NOBODY.includes(who)
        expect(whom === 'owner').toBe(said !== 'someone_else' && !unnamed)
      }
      journal.thread = thread
      run(chat, turn)
      await reads(read)
      for (const next of continued) {
        run(chat, turn, next)
        await reads(after ? after.continued : read)
      }
    })
  })

  it('names nobody to an app this computer reads when another chat, or nobody known, calls', async () => {
    const whom: unknown[] = []
    larkReads((asker, verified) => whom.push({ ...asker, verified }))
    journal.thread = null
    run([OWNER], { opens: fromDana })
    for (const caller of [CHAT, OTHER_CHAT, undefined]) {
      await readsLark(caller)
    }
    const nobody = { kind: 'unknown', notOwner: true, verified: false }
    expect(whom).toMatchObject([{ userId: 'U_DANA', verified: true }, nobody, nobody])
  })

  it('keeps the owner’s own next message theirs, though it names no sender', async () => {
    for (const thread of [SLACK_THREAD, null]) {
      journal.thread = thread
      for (const next of unsent) {
        run([OWNER], { opens: fromDana }, next)
        expect(await said()).toEqual(says('owner'))
      }
      // Nor does the owner pressing Continue, on an Orca that kept no typist.
      runningTurn(continued[1], true)
      journal.actsFor = [OWNER]
      expect(await said()).toEqual(says('owner'))
    }
  })

  it.each(['lark', 'telegram', 'discord', 'teams', 'plugin'])(
    'goes by who asked in %s when the read is in Slack',
    async (source) => {
      journal.thread = { source, externalId: 'chat-1' }
      for (const [role, read] of [
        ['member', 'someone_else'],
        ['owner', 'owner']
      ] as const) {
        const person = { source, userId: 'u-1', role }
        run([{ ...person, kind: 'person', workspaceId: null }], { opens: askedIn(source, person) })
        expect(await said()).toEqual(says(read))
      }
    }
  )

  it.each([
    ['an asker’s', [DANA]],
    ['a Member’s', [SOL]]
  ])('lets the owner read when they type while a turn runs in %s chat', async (_whose, chat) => {
    run(chat, { opens: typed })
    // A queued message keeps the stamp of who typed it, not of who sent it.
    journal.submissions = [
      { clientMessageId: 'c-u1', providerItemId: 'u1', origin: 'client', queuedMessageId: 'q-1' }
    ]
    expect(await said()).toEqual(says(undefined))
    run(chat, { opens: typed, joins: [report] })
    expect(await said()).toEqual(says(undefined))
  })

  it('is someone else’s when Orca can’t read the turn', async () => {
    run([OWNER], { opens: typed })
    journal.unreadable = true
    expect(await said()).toEqual(says('someone_else'))
  })

  it('goes on for whoever got an empty answer when Orca asks for it again', async () => {
    const again = {
      ...message,
      origin: 'connector',
      connectorClaim: { cutTurnId: 't0', cutKind: 'restart', origin: [] }
    }
    for (const [opens, read] of [
      [fromOwnerInSlack, undefined],
      [fromDana, 'someone_else']
    ] as const) {
      run([OWNER], { opens }, again)
      expect(await said()).toEqual(says(read))
    }
  })

  it('counts everyone in the chat once a worker’s report wakes it', async () => {
    for (const [chat, opens, read] of [
      [[OWNER], typed, 'owner'],
      [[OWNER], fromDana, 'someone_else'],
      [[DANA], fromDana, 'someone_else'],
      [[DANA], typed, 'someone_else'],
      [[DANA], fromOwnerInSlack, 'someone_else'],
      [[ROWAN], fromOwnerInSlack, undefined]
    ] as const) {
      run([...chat], { opens }, report)
      expect(await said()).toEqual(says(read))
      // Nor does Orca continuing the report's turn change whom it is for.
      for (const next of continued) {
        journal.items = [
          ...journal.items,
          journalRow('u2', next),
          journalRow('t2', { kind: 'turn', turnId: 'p2', state: 'running', userItemId: 'u2' })
        ]
        expect(await said()).toEqual(says(read))
        journal.items = journal.items.slice(0, -2)
      }
    }
  })

  it('leaves a turn no message opened as it was', async () => {
    run([OWNER], { opens: typed })
    journal.items = []
    expect(await said()).toEqual(says('owner'))
  })

  it('reads for a caller Orca didn’t verify', async () => {
    run([NOBODY], { opens: requestMail, asks: [NOBODY] })
    expect(await readSends()).toBeUndefined()
    expect(await readSends(OTHER_CHAT)).toBe('someone_else')
    run([ROWAN], { opens: requestMail, asks: [ROWAN] })
    expect(await readSends()).toBe('someone_else')
    // The owner's chat names them, whoever opened its turn.
    for (const turn of [
      { opens: by({ by: 'device', deviceId: 'd' }) },
      { opens: requestMail, asks: [NOBODY] }
    ]) {
      run([OWNER], turn)
      expect(await readSends(CHAT)).toBeUndefined()
      expect(await readSends()).toBe('someone_else')
    }
  })

  it('names the one person a turn is for, and nobody when there are several', async () => {
    const whom = async (chat: unknown[], turn: Turn) => {
      run(chat, turn)
      const { runtime } = context(CHAT)
      return whomBotTurnIsFor(runtime, 'bot-1', await runningTurnOf(runtime, CHAT))
    }
    journal.thread = { source: 'lark', externalId: 'cli_1:oc_1' }
    const inLark = { opens: askedIn('lark', { userId: 'ou_1', role: 'member' }) }
    const person = { kind: 'person', source: 'lark', userId: 'ou_1', role: 'member' }
    expect(await whom([OWNER], inLark)).toMatchObject({ ...person, workspaceId: 'cli_1' })
    expect(await whom([OWNER], { opens: requestMail, asks: [OWNER] })).toEqual({ kind: 'owner' })
    expect(await whom([OWNER], { opens: requestMail, asks: [ROWAN] })).toEqual({ kind: 'owner' })
    expect(await whom([DANA], { opens: requestMail, asks: [OWNER] })).toEqual(DANA)
    const notOwner = { kind: 'unknown', notOwner: true }
    const external = { kind: 'external', source: 'a2a', clientId: 'fixture-client' }
    for (const asks of [[external], [OWNER, external]]) {
      expect.soft(await whom(asks, { opens: requestMail, asks })).toEqual(notOwner)
    }
    expect(await whom([DANA], { opens: requestMail, asks: [SOL] })).toEqual(notOwner)
    expect(await whom([DANA], { opens: requestMail, asks: [NOBODY] })).toEqual(notOwner)
    expect(await whom([NOBODY], { opens: requestMail, asks: [NOBODY] })).toEqual(NOBODY)
  })
})

describe('the person a read names', () => {
  beforeEach(() => {
    postConnectorAction.mockReset().mockResolvedValue({ ok: true, value: { ok: true, result: {} } })
  })

  const DANA_THERE = { source: 'slack', workspaceId: 'T1', userId: 'U_DANA' }
  const SOL_THERE = { source: 'orca', workspaceId: 'orca', userId: SOL.userId }
  const fromSol = {
    ...message,
    typedBy: { by: 'device', deviceId: 'd-sol', accountId: SOL.userId, own: false }
  }
  const asking = (asker: object) => ({ ...fromDana, asker: { ...fromDana.asker, ...asker } })
  const says = async (verb: 'read' | 'post' | 'edit', session = CHAT) => {
    journal.looks = 0
    await sends(verb, session)
    // Whoever is named is who the turn was judged by.
    expect(verb === 'read' && session === CHAT ? journal.looks : 1).toBe(1)
    const { turnFor, turnPerson } = postConnectorAction.mock.calls.at(-1)?.[1] ?? {}
    return [turnFor, turnPerson]
  }

  it.each<[string, unknown, unknown[]]>([
    ['who asked', fromDana, ['someone_else', DANA_THERE]],
    ['nobody for the owner', typed, ['owner', undefined]],
    [
      'nobody for a request another assistant passed on',
      asking({ via: { kind: 'bot', userId: 'U_BOT', name: 'Scout' } }),
      ['someone_else', undefined]
    ],
    ['nobody for another app', asking({ app: true }), ['someone_else', undefined]]
  ])('is %s', async (_, opens, said) => {
    runningTurn(opens, false, [], typed)
    journal.actsFor = [OWNER]
    expect(await says('read')).toEqual(said)
  })

  it('is the Orca account of a Member who writes in their own chat', async () => {
    runningTurn(fromSol, false, [], message)
    journal.actsFor = [SOL]
    journal.thread = null
    onTestFinished(() => void (journal.thread = SLACK_THREAD))
    expect(await says('read')).toEqual(['someone_else', SOL_THERE])
    // The chat being theirs doesn't say who wrote.
    for (const opens of [
      message,
      { ...message, typedBy: { by: 'device', deviceId: 'd', own: true } }
    ]) {
      runningTurn(opens, false, [], fromSol)
      journal.actsFor = [SOL]
      expect(await says('read')).toEqual(['someone_else', undefined])
    }
    journal.actsFor = [ROWAN]
    // Rowan has full access.
    expect((await says('read'))[1]).toBeUndefined()
    journal.actsFor = [SOL, DANA]
    expect(await says('read')).toEqual(['someone_else', undefined])
  })

  it('is nobody for what another assistant asks inside Orca, in whomever’s chat', async () => {
    onTestFinished(() => void (journal.request = null))
    for (const [asker, chat] of [
      [DANA, OWNER],
      [DANA, DANA],
      [OWNER, DANA],
      [ROWAN, DANA]
    ]) {
      journal.request = { askers: [asker], askedBy: [asker] }
      runningTurn(mailOf('req-1'), false, [], typed)
      journal.actsFor = [chat]
      expect(await says('read')).toEqual(['someone_else', undefined])
    }
  })

  it('counts a teammate with full access as the owner where a passed-on request names them too', async () => {
    // The request comes without the Orca account their login is linked to; the chat has it.
    journal.request = { askers: [DANA], askedBy: [DANA] }
    onTestFinished(() => void (journal.request = null))
    runningTurn(mailOf('req-1'), false, [], typed)
    journal.actsFor = [{ ...DANA, viaAccount: ROWAN.userId }]
    expect(await says('read')).toEqual([undefined, undefined])
    expect(postConnectorAction).toHaveBeenCalledTimes(1)
  })

  it('is the Orca account of a Member whose automation runs', async () => {
    const run = { runId: 'run-1', automation: { id: 'auto-1', name: 'Digest' }, home: SOL.userId }
    runningTurn({ ...message, memorySource: 'Digest', automationRun: run }, false, [], typed)
    journal.actsFor = [OWNER]
    expect(await says('read')).toEqual(['someone_else', SOL_THERE])
  })

  const fromBob = asking({ userId: 'U_BOB', name: 'Bob' })
  const goesOn = { ...message, origin: 'restart-continuation' }

  it.each<[string, unknown]>([
    ['another person', fromBob],
    ['the owner', typed],
    ['another assistant', mailOf('req-1')],
    ['someone without a name', { ...message, origin: 'connector' }],
    ['a worker of nobody known', mailOf('report-1')]
  ])('is nobody once %s writes into the turn too', async (_, joins) => {
    journal.request = { askers: [DANA], askedBy: [DANA] }
    onTestFinished(() => void (journal.request = null))
    runningTurn(fromDana, false, [joins], typed)
    journal.actsFor = [OWNER]
    expect(await says('read')).toEqual(['someone_else', undefined])
    // Also into the turn Orca's continue goes on with.
    runningTurn(goesOn, false, [joins], fromDana)
    journal.actsFor = [OWNER]
    expect(await says('read')).toEqual(['someone_else', undefined])
  })

  it('stays who asked when Orca goes on with their turn', async () => {
    runningTurn(goesOn, false, [], fromDana)
    journal.actsFor = [OWNER]
    expect(await says('read')).toEqual(['someone_else', DANA_THERE])
  })

  it('is whom a worker’s report is for, and nobody when Orca can’t say', async () => {
    journal.work = {
      danas: { acts_for: JSON.stringify([DANA]) },
      passedOn: { acts_for: JSON.stringify([{ ...DANA, relayed: true }]) }
    }
    onTestFinished(() => void (journal.work = {}))
    for (const [dispatch, person] of [
      ['danas', DANA_THERE],
      ['passedOn', undefined],
      ['gone', undefined]
    ] as const) {
      for (const [opens, joined] of [
        [mailOf('report-1', dispatch), []],
        [fromDana, [mailOf('report-1', dispatch)]],
        [goesOn, [mailOf('report-1', dispatch)]]
      ] as const) {
        runningTurn(opens, false, [...joined], fromDana)
        expect(await says('read')).toEqual(['someone_else', person])
      }
    }
  })

  it('names a person to an app this computer reads as it does to the cloud', async () => {
    const whom: BotRequestAsker[] = []
    onTestFinished(() => void Object.assign(journal, { request: null, thread: SLACK_THREAD }))
    larkReads((asker) => whom.push(asker))
    journal.request = { askers: [DANA], askedBy: [DANA] }
    const isFor = { ...DANA, relayed: true }
    const run = { runId: 'run-1', automation: { id: 'auto-1', name: 'Digest' }, isFor }
    for (const [opens, joins] of [
      [fromDana, []],
      [fromDana, [fromBob]],
      [mailOf('req-1'), []],
      [{ ...message, memorySource: 'Digest', automationRun: run }, []]
    ] as const) {
      runningTurn(opens, false, [...joins], typed)
      journal.actsFor = [OWNER]
      for (const thread of [null, SLACK_THREAD]) {
        journal.thread = thread
        await readsLark(CHAT)
      }
    }
    // In a conversation the app knows who asked, as the cloud does.
    const [known, not] = ['person', 'unknown']
    expect(whom.map(({ kind }) => kind)).toEqual([known, known, not, known, not, known, not, known])
  })

  it('stays out of everything but reads, and of another session’s reads', async () => {
    runningTurn(fromDana, false, [], typed)
    expect(await says('post')).toEqual(['someone_else', undefined])
    expect(await says('edit')).toEqual(['someone_else', undefined])
    expect(await says('read', OTHER_CHAT)).toEqual(['someone_else', undefined])
  })
})
