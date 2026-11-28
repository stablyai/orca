import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  GOOGLE_OFFER_CLOCK_SKEW_MS,
  GOOGLE_OFFER_REPLAY_WINDOW_MS,
  MAX_GOOGLE_OFFER_ACTIONS
} from '../../../../shared/bots/bot-offer-answers'
import { BotController } from '../../../bots/bot-controller'
import { LEGACY_OFFER_CLAIM_SEND_MS } from '../../../bots/bot-offer-answer-writes'
import { localBotHomeFilesystem } from '../../../bots/bot-home'
import { makeTestBot } from '../../../bots/bot.test-fixture'
import {
  closeTestStores,
  createStore,
  readPersistedStateJson,
  testState
} from '../../../persistence/persistence-test-harness'
import type * as BotChatSession from '../../../bots/bot-chat-session'
import type { RpcContext } from '../core'
import { RpcDispatcher } from '../dispatcher'
import { BOT_OFFER_ANSWER_METHOD } from './bots-offer-answer'
import { GOOGLE_METHODS } from './google'

type Send = {
  envelope: { sessionId: string; clientOperationId: string }
  body: { blocks: { text: string }[] }
}

const { host, sends, chat, googleConnect } = vi.hoisted(() => {
  const sends: Send[] = []
  /** Every operation id the chat was asked to admit, refused ones included. */
  const attempts: string[] = []
  const googleConnect: { connected: string[]; defaultAccount: string } = {
    connected: [],
    defaultAccount: 'default@example.com'
  }
  // The host journal: an operation id it already admitted replays that turn.
  const admitted = new Map<
    string,
    { sessionId: string; result: { ok: true; value: { clientMessageId: string; queued: object } } }
  >()
  const chat = {
    beforeNext: async (): Promise<boolean> => true,
    /** The next admitted send reaches its caller as a rejection. */
    failAfterAdmit: false,
    admitted,
    attempts
  }
  const host = {
    deps: {
      store: {
        getConversation: (sessionId: string) => ({
          sessionId,
          provider: 'claude',
          location: { workspaceId: sessionId === 'foreign' ? 'folder:other' : 'folder:home-1' }
        }),
        requireWritableRecord: () => ({ lease: { runtimeFence: 1 } })
      }
    },
    send: async (_caller: unknown, input: Send) => {
      attempts.push(input.envelope.clientOperationId)
      const replay = admitted.get(input.envelope.clientOperationId)
      if (replay) {
        // The same id with another chat is another request, which the host refuses.
        return replay.sessionId === input.envelope.sessionId
          ? replay.result
          : { ok: false, refusal: { code: 'agent_session_operation_conflict' } }
      }
      const admit = chat.beforeNext
      chat.beforeNext = async () => true
      if (!(await admit())) {
        return { ok: false, refusal: { code: 'agent_session_not_writable' } }
      }
      sends.push(input)
      const result = {
        ok: true as const,
        value: { clientMessageId: `m${sends.length}`, queued: {} }
      }
      admitted.set(input.envelope.clientOperationId, {
        sessionId: input.envelope.sessionId,
        result
      })
      if (chat.failAfterAdmit) {
        chat.failAfterAdmit = false
        throw new Error('The send failed after the host took it.')
      }
      return result
    },
    waitForSendSettlement: async () => undefined
  }
  return { host, sends, chat, googleConnect }
})

vi.mock('../../../google/google-connect-slot', () => ({
  resolveGoogleConnect: async () => ({
    accounts: async () => googleConnect.connected.map((email) => ({ email })),
    defaultAccount: async () => googleConnect.defaultAccount
  })
}))

vi.mock('../../../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => host
}))

vi.mock('../../../bots/bot-chat-session', async (actual) => {
  const real = await actual<typeof BotChatSession>()
  return {
    ...real,
    runtimeBotChats: (runtime: { bots: BotChatSession.BotChatDependencies['bots'] }) =>
      real.botChatSessions({
        bots: runtime.bots,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a send to an open Chat reads only these.
        host: async () => host as unknown as BotChatSession.BotChatHost,
        createChat: async () => {},
        showTab: async () => {},
        closeChat: async () => ({ stopped: true }),
        dropUnreadMail: async () => {}
      })
  }
})

let store: ReturnType<typeof createStore>
let dispatcher: RpcDispatcher
let bots: BotController
const actionIds = new Map<string, string>()

beforeEach(async () => {
  sends.length = 0
  actionIds.clear()
  chat.beforeNext = async () => true
  chat.failAfterAdmit = false
  chat.admitted.clear()
  chat.attempts.length = 0
  googleConnect.connected = ['a', 'b', 'c', 'default'].map((name) => `${name}@example.com`)
  googleConnect.defaultAccount = 'default@example.com'
  testState.dir = await mkdtemp(join(tmpdir(), 'orca-bot-offer-'))
  store = createStore()
  store.saveBot(
    makeTestBot({
      id: 'b1',
      agent: 'claude',
      chatSessionId: 'chat-1',
      folderWorkspaceId: 'home-1',
      google: true,
      googleAccounts: ['a@example.com']
    })
  )
  await store.flushPendingOrThrowAsync()
  startHost()
})

function startHost(): void {
  bots = new BotController({
    getStore: () => store,
    notifyBotsWritten: () => {},
    createFolderWorkspace: async () => {
      throw new Error('The bot already has a home.')
    },
    deleteFolderWorkspace: async () => {},
    deleteBotAutomations: async () => {},
    botsRoot: () => testState.dir,
    slackIconsRoot: () => testState.dir,
    filesystem: localBotHomeFilesystem
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the dispatcher and these methods only read these fields.
  const runtime = {
    bots,
    getRuntimeId: () => 'offer-test',
    ensureStructuredAgentSessionHost: async () => host
  } as unknown as RpcContext['runtime']
  dispatcher = new RpcDispatcher({
    runtime,
    methods: [
      BOT_OFFER_ANSWER_METHOD,
      ...GOOGLE_METHODS.filter((entry) =>
        ['google.bot.connected', 'google.bot.set'].includes(entry.name)
      )
    ]
  })
}

async function restartHost(): Promise<void> {
  await closeTestStores()
  store = createStore()
  startHost()
}

afterEach(async () => {
  vi.restoreAllMocks()
  await closeTestStores()
  await rm(testState.dir, { recursive: true, force: true })
})

const desktop = { caller: { kind: 'desktop' as const } }
const paired = {
  authenticatedCallerFingerprint: 'test-fingerprint',
  pairedDeviceId: 'test-device',
  clientKind: 'runtime' as const
}

async function request(
  method: string,
  params: unknown,
  client: typeof desktop | typeof paired = desktop
) {
  const response = await dispatcher.dispatch(
    { id: 'offer', authToken: 'test', method, params },
    client
  )
  if (!response.ok) {
    throw new Error(response.error.message)
  }
  return response.result
}

function importItems(items: string[], sessionId: string | undefined = 'chat-1') {
  return request(
    'bots.offer.answer',
    {
      botId: 'b1',
      sessionId,
      text: `Import ${items.join(',')}`,
      answer: { cardId: 'plan', sent: { chosen: items } }
    },
    paired
  )
}

function actionId(label: string): string {
  const prior = actionIds.get(label)
  if (prior) {
    return prior
  }
  const id = `${Date.now()}-${randomUUID()}`
  actionIds.set(label, id)
  return id
}

function googleAccount(account: string, action: string, sessionId?: string) {
  return request('google.bot.connected', {
    botId: 'b1',
    sessionId,
    account: `${account}@example.com`,
    card: { cardId: 'google', actionId: actionId(action) }
  })
}

function persistedBot() {
  const persisted: {
    bots: { offerAnswers?: { cardId: string }[]; googleAccounts?: string[] }[]
  } = JSON.parse(readPersistedStateJson())
  return persisted.bots[0]
}

function persistedCard(cardId: string): unknown {
  return persistedBot()?.offerAnswers?.find((entry) => entry.cardId === cardId)
}

/** Fails the profile write after the turn's own write, which comes first: the answer's save. */
function failAnswerSave(fail: ReturnType<typeof createStore>['flushPendingOrThrowAsync']): void {
  const flush = store.flushPendingOrThrowAsync.bind(store)
  vi.spyOn(store, 'flushPendingOrThrowAsync')
    .mockImplementationOnce(flush)
    .mockImplementationOnce(fail)
}

const heardAccounts = () =>
  sends.map((send) => send.body.blocks[0]?.text.match(/account (\S+)/)?.[1])

describe('host-confirmed offer answers', () => {
  it('replays the admitted turn when the send fails after the host took it', async () => {
    chat.failAfterAdmit = true
    await expect(importItems(['1', '2'])).rejects.toThrow('failed after the host took it')
    expect(bots.list()[0]?.offerAnswers?.[0]).not.toHaveProperty('sent')
    expect(persistedCard('plan')).toMatchObject({ turn: { text: 'Import 1,2' } })
    await expect(importItems(['1', '2'])).resolves.toMatchObject({
      sent: true,
      answer: { sent: { chosen: ['1', '2'] } }
    })
    expect(sends.map((send) => send.body.blocks[0]?.text)).toEqual(['Import 1,2'])
    expect(persistedCard('plan')).toMatchObject({ sent: { chosen: ['1', '2'] } })
  })

  it('mints a new turn id after a refused send', async () => {
    chat.beforeNext = async () => false
    await expect(importItems(['1'])).resolves.toEqual({ sent: false })
    await expect(importItems(['1'])).resolves.toMatchObject({ sent: true })
    expect(chat.attempts).toHaveLength(2)
    expect(chat.attempts[1]).not.toBe(chat.attempts[0])
    expect(sends).toHaveLength(1)
  })

  it("refuses an older client's claim while a newer answer on the card is being told", async () => {
    const claims: string[] = []
    const claim = (chosen: string, cardId = 'plan') =>
      bots.update('b1', { offerAnswer: { cardId, sent: { chosen: [chosen] }, claim: true } }).then(
        () => 'claimed',
        (error: Error) => error.message
      )
    chat.beforeNext = async () => {
      claims.push(await claim('old'))
      return true
    }
    await expect(importItems(['1'])).resolves.toMatchObject({ sent: true })
    expect(claims).toEqual(['This card is still being answered. Try again in a moment.'])
    expect(sends).toHaveLength(1)
    expect(persistedCard('plan')).toMatchObject({ sent: { chosen: ['1'] } })

    // A send the host may have admitted holds the card the same way until its retry settles it.
    chat.failAfterAdmit = true
    const lostSend = request(
      'bots.offer.answer',
      {
        botId: 'b1',
        sessionId: 'chat-1',
        text: 'Import 2',
        answer: { cardId: 'plan-2', sent: { chosen: ['2'] } }
      },
      paired
    )
    await expect(lostSend).rejects.toThrow('failed after the host took it')
    await expect(claim('old', 'plan-2')).resolves.toBe(
      'This card is still being answered. Try again in a moment.'
    )
  })

  it("never confirms an older client's claim as heard", async () => {
    const now = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(now)
    await bots.update('b1', {
      offerAnswer: { cardId: 'plan', sent: { chosen: ['1'] }, claim: true }
    })
    await expect(importItems(['2'])).rejects.toThrow('still being answered')
    // The older client's send was refused: it gives the claim back, and this answer goes.
    await bots.update('b1', { offerAnswer: { cardId: 'plan', release: 'sent' } })
    await expect(importItems(['2'])).resolves.toMatchObject({
      sent: true,
      answer: { sent: { chosen: ['2'] } }
    })
    expect(sends.map((send) => send.body.blocks[0]?.text)).toEqual(['Import 2'])

    // A claim never given back, whose send never started: the card stays answered, but not as heard.
    await bots.update('b1', { offerAnswer: { cardId: 'other', dismissed: true, claim: true } })
    const other = () =>
      request(
        'bots.offer.answer',
        {
          botId: 'b1',
          sessionId: 'chat-1',
          text: 'Dismiss',
          answer: { cardId: 'other', dismissed: true }
        },
        paired
      )
    await expect(other()).rejects.toThrow('still being answered')
    vi.spyOn(Date, 'now').mockReturnValue(now + LEGACY_OFFER_CLAIM_SEND_MS)
    await expect(other()).resolves.toEqual({
      sent: false,
      answer: { cardId: 'other', dismissed: true }
    })
    expect(sends).toHaveLength(1)
  })

  it("never confirms an older client's Google claim on the same account as heard", async () => {
    const now = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(now)
    await bots.update('b1', {
      offerAnswer: { cardId: 'google', sent: { chosen: ['a@example.com'] }, claim: true }
    })
    vi.spyOn(Date, 'now').mockReturnValue(now + LEGACY_OFFER_CLAIM_SEND_MS)
    const signedIn = await googleAccount('a', 'same-account')
    expect(signedIn).toMatchObject({ sent: false, answer: { sent: { chosen: ['a@example.com'] } } })
    // A replay of that action is no proof either.
    await expect(googleAccount('a', 'same-account')).resolves.toMatchObject({ sent: false })
    expect(sends).toEqual([])
  })

  it('replays a recorded Google action after the host clock steps back', async () => {
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    await googleAccount('a', 'first')
    clock.mockReturnValue(now - GOOGLE_OFFER_CLOCK_SKEW_MS - 60_000)
    await expect(googleAccount('a', 'first')).resolves.toMatchObject({
      sent: false,
      answer: { sent: { chosen: ['a@example.com'] } }
    })
    expect(sends).toHaveLength(1)
  })

  it('refuses a same-account sign-in once that account is disconnected', async () => {
    await googleAccount('a', 'first')
    googleConnect.connected = googleConnect.connected.filter((email) => email !== 'a@example.com')
    await expect(googleAccount('a', 'second')).rejects.toThrow(
      "a@example.com isn't connected on this computer."
    )
    expect(persistedCard('google')).toMatchObject({
      googleActionIds: [actionId('first')]
    })
  })

  it('replays an admitted Google announcement after its account became the default', async () => {
    chat.failAfterAdmit = true
    await expect(googleAccount('b', 'first')).rejects.toThrow('failed after the host took it')
    googleConnect.defaultAccount = 'b@example.com'
    await expect(googleAccount('b', 'first')).resolves.toMatchObject({
      sent: true,
      answer: { sent: { chosen: ['b@example.com'] } }
    })
    expect(heardAccounts()).toEqual(['b@example.com'])
    expect(persistedCard('google')).toMatchObject({
      sent: { chosen: ['b@example.com'] },
      googleActionIds: [actionId('first')]
    })
  })

  it('finishes an admitted Google action under its own receipt before a different action', async () => {
    chat.failAfterAdmit = true
    await expect(googleAccount('b', 'first')).rejects.toThrow('failed after the host took it')
    await expect(googleAccount('c', 'second')).resolves.toMatchObject({
      sent: true,
      answer: { sent: { chosen: ['c@example.com'] } }
    })
    expect(heardAccounts()).toEqual(['b@example.com', 'c@example.com'])
    expect(persistedCard('google')).toMatchObject({
      sent: { chosen: ['c@example.com'] },
      googleActionIds: [actionId('first'), actionId('second')]
    })
    // The earlier action's retry finds its receipt and tells nothing again.
    await expect(googleAccount('b', 'first')).resolves.toMatchObject({ sent: false })
    expect(sends).toHaveLength(2)
  })

  it('finishes an admitted dismissal before a Google sign-in on the same card', async () => {
    chat.failAfterAdmit = true
    const dismiss = request(
      'bots.offer.answer',
      {
        botId: 'b1',
        sessionId: 'chat-1',
        text: 'Dismiss',
        answer: { cardId: 'google', dismissed: true }
      },
      paired
    )
    await expect(dismiss).rejects.toThrow('failed after the host took it')
    await expect(googleAccount('b', 'first')).resolves.toMatchObject({
      sent: true,
      answer: { dismissed: true, sent: { chosen: ['b@example.com'] } }
    })
    expect(sends.map((send) => send.body.blocks[0]?.text.split(' ')[0])).toEqual([
      'Dismiss',
      'Connected'
    ])
    expect(persistedCard('google')).toMatchObject({
      dismissed: true,
      sent: { chosen: ['b@example.com'] },
      googleActionIds: [actionId('first')]
    })
  })

  it('replays an admitted answer after a restart instead of telling the bot again', async () => {
    chat.failAfterAdmit = true
    await expect(importItems(['1', '2'])).rejects.toThrow('failed after the host took it')
    await restartHost()
    // The kept turn holds the card against an older client's claim, even after a restart.
    await expect(
      bots.update('b1', {
        offerAnswer: { cardId: 'plan', sent: { chosen: ['old'] }, claim: true }
      })
    ).rejects.toThrow('still being answered')
    await expect(importItems(['1', '2'])).resolves.toMatchObject({
      sent: true,
      answer: { sent: { chosen: ['1', '2'] } }
    })
    expect(sends).toHaveLength(1)
    expect(persistedCard('plan')).not.toHaveProperty('turn')
  })

  it.each([false, true])(
    "replays a lost Chat answer into that Chat after the bot's Chat is replaced (restart: %s)",
    async (restart) => {
      const homeAnswer = () =>
        request(
          'bots.offer.answer',
          {
            botId: 'b1',
            text: 'Import 1',
            answer: { cardId: 'plan', sent: { chosen: ['1'] } }
          },
          paired
        )
      chat.failAfterAdmit = true
      await expect(homeAnswer()).rejects.toThrow('failed after the host took it')
      expect(persistedCard('plan')).toMatchObject({ turn: { sessionId: 'chat-1' } })
      if (restart) {
        await restartHost()
      }
      await bots.setChatSession('b1', 'chat-2')
      await expect(homeAnswer()).resolves.toMatchObject({
        sent: true,
        answer: { sent: { chosen: ['1'] } }
      })
      expect(sends.map((send) => send.envelope.sessionId)).toEqual(['chat-1'])
    }
  )

  it("saves a Chat answer's turn before its retry is told, after the first save failed", async () => {
    const homeAnswer = () =>
      request(
        'bots.offer.answer',
        { botId: 'b1', text: 'Import 1', answer: { cardId: 'plan', sent: { chosen: ['1'] } } },
        paired
      )
    vi.spyOn(store, 'flushPendingOrThrowAsync').mockRejectedValueOnce(
      new Error('Profile unavailable')
    )
    await expect(homeAnswer()).rejects.toThrow('Profile unavailable')
    expect(sends).toEqual([])
    chat.failAfterAdmit = true
    await expect(homeAnswer()).rejects.toThrow('failed after the host took it')
    expect(persistedCard('plan')).toMatchObject({ turn: { sessionId: 'chat-1' } })
    await restartHost()
    await expect(homeAnswer()).resolves.toMatchObject({ sent: true })
    expect(sends).toHaveLength(1)
  })

  it('returns the recorded import after a lost confirmation without queuing a second turn', async () => {
    const lostReply = importItems(['1', '2']).then(() => {
      throw new Error('The connection closed before the reply.')
    })
    await expect(lostReply).rejects.toThrow('closed before the reply')
    await restartHost()
    const retry = await importItems(['1'])
    expect(sends.map((send) => send.body.blocks[0]?.text)).toEqual(['Import 1,2'])
    expect(retry).toMatchObject({ sent: false, answer: { sent: { chosen: ['1', '2'] } } })
    expect(persistedCard('plan')).toMatchObject({ sent: { chosen: ['1', '2'] } })
    await expect(importItems(['1'], 'foreign')).rejects.toThrow("isn't one of this bot's")
  })

  it.each([false, true])(
    'saves an admitted answer without resending after a save failure (committed: %s)',
    async (committed) => {
      const flush = store.flushPendingOrThrowAsync.bind(store)
      failAnswerSave(async (options) => {
        if (committed) {
          await flush(options)
        }
        throw new Error('Profile write unconfirmed')
      })
      await expect(importItems(['1', '2'])).rejects.toThrow('Profile write unconfirmed')
      expect(bots.list()[0]?.offerAnswers?.[0]).not.toHaveProperty('sent')
      if (committed) {
        expect(persistedCard('plan')).toEqual({ cardId: 'plan', sent: { chosen: ['1', '2'] } })
      } else {
        expect(persistedCard('plan')).not.toHaveProperty('sent')
      }
      const edited = await bots.update('b1', { offerAnswer: { cardId: 'other', dismissed: true } })
      expect(edited.offerAnswers).toContainEqual({ cardId: 'other', dismissed: true })
      expect(edited.offerAnswers?.find((entry) => entry.cardId === 'plan')).not.toHaveProperty(
        'sent'
      )
      await expect(importItems(['2'])).resolves.toMatchObject({
        answer: { sent: { chosen: ['1', '2'] } }
      })
      expect(sends.map((send) => send.body.blocks[0]?.text)).toEqual(['Import 1,2'])
      expect(persistedCard('plan')).toMatchObject({ sent: { chosen: ['1', '2'] } })
    }
  )

  it('never tells a turn whose own save failed', async () => {
    vi.spyOn(store, 'flushPendingOrThrowAsync').mockRejectedValueOnce(
      new Error('Profile unavailable')
    )
    await expect(importItems(['1'])).rejects.toThrow('Profile unavailable')
    expect(sends).toEqual([])
    expect(bots.offerAnswerWrites.answering(JSON.stringify(['b1', 'plan']))).toBe(false)
    await expect(importItems(['1'])).resolves.toMatchObject({ sent: true })
    expect(sends).toHaveLength(1)
  })

  it('discards an admitted answer awaiting a save when the bot is deleted', async () => {
    failAnswerSave(async () => {
      throw new Error('Profile unavailable')
    })
    await expect(importItems(['1'])).rejects.toThrow('Profile unavailable')
    expect(bots.offerAnswerWrites.pending.size).toBe(1)
    await bots.delete({ botId: 'b1', deleteFolder: false })
    expect(bots.offerAnswerWrites.pending.size).toBe(0)
    expect(bots.list()).toEqual([])
  })

  it('keeps a newer Google choice across a competing refusal, a delayed sign-in, and a replay', async () => {
    await googleAccount('a', 'first')
    const signIn = Promise.withResolvers<void>()
    const delayedAnswer = signIn.promise.then(async () => {
      await request('google.bot.set', {
        botId: 'b1',
        on: true,
        accounts: ['a@example.com', 'c@example.com', 'b@example.com']
      })
      return googleAccount('b', 'late-sign-in')
    })
    await request('google.bot.set', {
      botId: 'b1',
      on: true,
      accounts: ['a@example.com', 'c@example.com']
    })
    const refused = Promise.withResolvers<boolean>()
    const started = Promise.withResolvers<void>()
    chat.beforeNext = () => {
      started.resolve()
      return refused.promise
    }
    const older = googleAccount('b', 'refused', 'chat-1')
    await started.promise
    const newer = googleAccount('c', 'newer', 'chat-1')
    refused.resolve(false)
    await expect(older).resolves.toEqual({ sent: false })
    await expect(newer).resolves.toMatchObject({ answer: { sent: { chosen: ['c@example.com'] } } })
    signIn.resolve()
    await expect(delayedAnswer).resolves.toMatchObject({
      answer: { sent: { chosen: ['b@example.com'] } }
    })
    await googleAccount('a', 'return-to-first')
    await restartHost()
    await expect(googleAccount('c', 'newer')).resolves.toMatchObject({
      answer: { sent: { chosen: ['a@example.com'] } }
    })
    expect(heardAccounts()).toEqual([
      'a@example.com',
      'c@example.com',
      'b@example.com',
      'a@example.com'
    ])
    expect(persistedCard('google')).toMatchObject({ sent: { chosen: ['a@example.com'] } })
    expect(persistedBot()?.googleAccounts).toEqual([
      'a@example.com',
      'c@example.com',
      'b@example.com'
    ])
  })

  it('remembers a default-account sign-in without pinning the account or announcing it', async () => {
    await googleAccount('default', 'default-sign-in')
    expect(persistedCard('google')).toMatchObject({
      cardId: 'google',
      googleActionIds: [actionId('default-sign-in')]
    })
    expect(persistedCard('google')).not.toHaveProperty('sent')
    await googleAccount('a', 'another-account')
    await googleAccount('default', 'default-sign-in', 'chat-1')
    expect(heardAccounts()).toEqual(['a@example.com'])
  })

  it('replays an action through the retention boundary and refuses it after expiry', async () => {
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    await googleAccount('a', 'first')
    clock.mockReturnValue(now + GOOGLE_OFFER_REPLAY_WINDOW_MS)
    await expect(googleAccount('a', 'first')).resolves.toMatchObject({
      sent: false,
      answer: { sent: { chosen: ['a@example.com'] } }
    })

    clock.mockReturnValue(now + GOOGLE_OFFER_REPLAY_WINDOW_MS + 1)
    await expect(googleAccount('a', 'first')).rejects.toThrow('card answer expired')
    await googleAccount('b', 'newly-signed-in')
    clock.mockReturnValue(now + GOOGLE_OFFER_REPLAY_WINDOW_MS)
    await expect(googleAccount('a', 'first')).rejects.toThrow('card answer expired')
    expect(heardAccounts()).toEqual(['a@example.com', 'b@example.com'])
    expect(persistedCard('google')).toMatchObject({
      googleActionIds: [actionId('newly-signed-in')]
    })
  })

  it('keeps every unexpired receipt when the card reaches its limit', async () => {
    const ids = Array.from({ length: MAX_GOOGLE_OFFER_ACTIONS }, (_, index) =>
      actionId(`existing-${index}`)
    )
    await bots.update('b1', {
      offerAnswerConfirmation: {
        cardId: 'google',
        answers: [{ cardId: 'google', sent: { chosen: ['a@example.com'] }, googleActionIds: ids }]
      }
    })
    await expect(googleAccount('b', 'over-limit')).rejects.toThrow('too many recent Google answers')
    await expect(googleAccount('a', 'existing-0')).resolves.toMatchObject({
      answer: { sent: { chosen: ['a@example.com'] } }
    })
    expect(sends).toEqual([])
    expect(persistedCard('google')).toMatchObject({ googleActionIds: ids })
  })

  it.each([false, true])(
    'preserves the admitted receipt boundary across a backward clock step (retry save: %s)',
    async (retrySave) => {
      const now = Date.now()
      const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
      const expired = actionId('expires-first')
      clock.mockReturnValue(now + 1)
      const retained = Array.from({ length: MAX_GOOGLE_OFFER_ACTIONS - 1 }, (_, index) =>
        actionId(`retained-${index}`)
      )
      await bots.update('b1', {
        offerAnswerConfirmation: {
          cardId: 'google',
          answers: [
            {
              cardId: 'google',
              sent: { chosen: ['a@example.com'] },
              googleActionIds: [expired, ...retained]
            }
          ]
        }
      })
      if (retrySave) {
        failAnswerSave(async () => {
          throw new Error('Profile unavailable')
        })
      }

      const admitted = Promise.withResolvers<void>()
      const completeSend = Promise.withResolvers<boolean>()
      chat.beforeNext = () => {
        admitted.resolve()
        return completeSend.promise
      }
      const boundary = now + GOOGLE_OFFER_REPLAY_WINDOW_MS
      clock.mockReturnValue(boundary + 1)
      const accepted = googleAccount('b', 'new-action')
      await admitted.promise
      clock.mockReturnValue(boundary)
      completeSend.resolve(true)
      if (retrySave) {
        await expect(accepted).rejects.toThrow('Profile unavailable')
        await googleAccount('b', 'new-action')
      } else {
        await expect(accepted).resolves.toMatchObject({ sent: true })
      }

      expect
        .soft(persistedCard('google'))
        .toHaveProperty('googleActionIds.length', MAX_GOOGLE_OFFER_ACTIONS)
      await restartHost()
      const reopened = bots.list()[0]?.offerAnswers?.find((answer) => answer.cardId === 'google')
      const replayed = await googleAccount('a', 'retained-0')
      expect.soft(heardAccounts()).toEqual(['b@example.com'])
      expect.soft(reopened?.googleActionIds).toEqual([...retained, actionId('new-action')])
      expect(reopened).toMatchObject({
        sent: { chosen: ['b@example.com'] },
        googleReplayCutoff: now + 1
      })
      expect(replayed).toMatchObject({
        answer: { sent: { chosen: ['b@example.com'] } }
      })
    }
  )

  it('retains an older stored choice without replay receipts through a reopen', async () => {
    await bots.update('b1', {
      offerAnswerConfirmation: {
        cardId: 'google',
        answers: [{ cardId: 'google', sent: { chosen: ['a@example.com'] } }]
      }
    })
    await restartHost()
    expect(bots.list()[0]?.offerAnswers).toMatchObject([{ sent: { chosen: ['a@example.com'] } }])
    await googleAccount('b', 'new-action-on-older-card')
    expect(heardAccounts()).toEqual(['b@example.com'])
  })
})
