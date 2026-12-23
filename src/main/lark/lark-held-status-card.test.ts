import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ConversationEvent } from '../external-conversations/external-conversation-events'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import {
  APP_SCOUT,
  cleanupTopicHarness,
  createTopicHarness,
  topicMentionEvent,
  type TopicHarnessTracker
} from './__tests__/lark-topic-test-harness'
import { LarkHostService } from './lark-host-service'
import { larkConversationExternalId, larkReplyAccount } from './lark-message-text'

const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')
const EXT = larkConversationExternalId(APP_SCOUT, 'omt_alpha')
const conversation = { source: 'lark' as const, externalId: EXT }
// Only a live status card carries it.
const STOP = '"action":"stop"'

describe('Lark messages without a mention (real service, messages in, cards and posts out)', () => {
  const tracker: TopicHarnessTracker = { dirs: [], servers: [], services: [] }
  let previousSecretStore: PropertyDescriptor | undefined

  beforeEach(() => {
    previousSecretStore = Object.getOwnPropertyDescriptor(globalThis, SECRET_STORE_SLOT)
    const unused = () => {
      throw new Error('unused')
    }
    setSecretStore({
      isEncryptionAvailable: () => false,
      describeProtectionGap: () => null,
      encryptString: unused,
      decryptString: unused
    })
  })

  afterEach(async () => {
    Object.defineProperty(
      globalThis,
      SECRET_STORE_SLOT,
      previousSecretStore ?? { value: undefined, writable: true, configurable: true }
    )
    await cleanupTopicHarness(tracker)
  })

  /** A topic the assistant already answered once; `ops` holds only what came after. */
  async function followedTopic() {
    const h = await createTopicHarness(tracker)
    const { server, outbox, fake } = h
    let service = h.service
    let at = 1_000
    const ask = async (id: string, text: string, mention = false) => {
      const createTime = `17000000${++at}00`
      const event = topicMentionEvent({
        id,
        threadId: 'omt_alpha',
        rootId: 'om_root',
        createTime,
        text: mention ? `@_user_1 ${text}` : text
      })
      if (!mention) {
        event.message = Object.assign({}, event.message, { mentions: [] })
      }
      const before = fake.turns.length
      await server.pushEvent(APP_SCOUT, 'im.message.receive_v1', event)
      await vi.waitFor(() => {
        expect(fake.turns).toHaveLength(before + 1)
        const thread = h.stateStore.findThread(APP_SCOUT, { threadId: 'omt_alpha' })
        expect(thread?.lastHandledCreateTime).toBe(createTime)
      })
      return fake.turns[before]!
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the service reads only the fields given
    const emit = (event: object) => fake.emit({ conversation, ...event } as ConversationEvent)
    const step = (text: string) => emit({ kind: 'activity', turnId: at, text })
    const end = async (
      ids: string[],
      fill: { outcome: string; prose?: string; failure?: object }
    ) => {
      for (const id of ids) {
        outbox.rows.push({
          account: larkReplyAccount(APP_SCOUT),
          deliveryId: id,
          conversation,
          sessionId: 'sess_scout',
          epoch: 'ep_1',
          messageId: `m_${id}`,
          queued: false,
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a row's fill as the journal stores it
          fill: {
            answerDeliveryId: ids[0],
            tookMs: 2_000,
            filledAt: 1_700_000_002_000,
            ...fill
          } as never
        })
      }
      service.repliesFilled()
      emit({ kind: 'turn-ended', turnId: at, stateOnly: true, answerDeliveryId: ids[0], at })
      await vi.waitFor(() => expect(outbox.rows).toHaveLength(0))
    }
    const restart = async () => {
      service.stop()
      service = new LarkHostService({
        userDataPath: h.dir,
        getBots: () => h.bots,
        seam: () => fake.seam,
        host: () => ({}),
        replyJournal: () => outbox.journal,
        credentialStore: h.credStore,
        stateStore: h.stateStore,
        isEnabled: () => true,
        domainOverride: server.baseUrl
      })
      tracker.services.push(service)
      await service.start()
      await server.waitForClient(APP_SCOUT)
    }
    await ask('om_root', 'hello', true)
    await end(['om_root'], { outcome: 'answered', prose: 'Hi.' })
    const from = server.ops.length
    const ops = () =>
      server.ops.slice(from).map((op) => {
        const shown = op.content ?? ''
        return op.kind === 'delete'
          ? 'delete'
          : `${op.kind}:${shown.includes(STOP) ? 'card' : 'other'}`
      })
    const said = (words: string) => server.ops.slice(from).some((op) => op.content?.includes(words))
    return { ask, step, emit, end, restart, ops, said, server }
  }

  const quiet = { outcome: 'quiet' }

  it('leaves nothing in the chat for a silent turn', async () => {
    const t = await followedTopic()
    await t.ask('om_1', 'Sam, can you take the review?')
    // The reaction says it was read, and goes without a trace.
    expect(t.server.reactions.at(-1)?.messageId).toBe('om_1')
    await t.end(['om_1'], quiet)
    expect(t.ops()).toEqual([])
    await vi.waitFor(() => expect(t.server.deletedReactions.at(-1)?.messageId).toBe('om_1'))
  })

  it.each([
    ['an answer', { outcome: 'answered', prose: 'Blue.' }, 'Blue.'],
    ['a long answer', { outcome: 'answered', prose: `${'word '.repeat(3_000)}end.` }, 'word word'],
    ['an error', { outcome: 'failed' }, 'Scout']
  ])('posts %s with no card before it', async (_name, fill, words) => {
    const t = await followedTopic()
    await t.ask('om_1', 'and the second one?')
    await t.end(['om_1'], fill)
    expect(t.ops()).not.toContain('delete')
    expect(t.ops()).not.toContain('reply:card')
    expect(t.said(words)).toBe(true)
  })

  it('shows one card with Stop from the first step on, and folds it for the answer', async () => {
    const t = await followedTopic()
    await t.ask('om_1', 'now run the tests')
    expect(t.ops()).toEqual([])
    t.step('Running tests')
    t.step('Running more tests')
    await vi.waitFor(() => expect(t.ops()).toEqual(['reply:card']))
    expect(t.said('Running more tests')).toBe(true)
    await t.end(['om_1'], { outcome: 'answered', prose: 'All pass.' })
    expect(t.ops().filter((op) => op === 'reply:card')).toHaveLength(1)
    expect(t.ops()).not.toContain('delete')
    expect(t.said('All pass.')).toBe(true)
  })

  it('shows the card when the turn asks something', async () => {
    const t = await followedTopic()
    await t.ask('om_1', 'pick a colour')
    expect(t.ops()).toEqual([])
    t.emit({
      kind: 'prompt',
      prompt: {
        kind: 'question',
        promptId: 'p1',
        question: 'Which colour?',
        options: [{ id: 'a', label: 'Blue' }]
      }
    })
    await vi.waitFor(() => expect(t.said('Which colour?')).toBe(true))
    expect(t.ops()[0]).toBe('reply:card')
  })

  it('posts no question that was answered in Orca while its held card was still being posted', async () => {
    const t = await followedTopic()
    await t.ask('om_1', 'pick a colour')
    const prompt = {
      kind: 'question',
      promptId: 'p1',
      question: 'Which colour?',
      options: [{ id: 'a', label: 'Blue' }]
    }
    t.emit({ kind: 'prompt', prompt })
    t.emit({ kind: 'prompt', prompt, answered: true, answeredWith: 'Blue' })
    await vi.waitFor(() => expect(t.ops()).toEqual(['reply:card']))
    await t.end(['om_1'], { outcome: 'answered', prose: 'Blue it is.' })
    expect(t.said('Which colour?')).toBe(false)
  })

  it('shows the card at once when a mention joins a held turn, and ends both messages', async () => {
    const t = await followedTopic()
    await t.ask('om_1', 'Sam, lunch?')
    await t.ask('om_2', 'summarize this', true)
    await vi.waitFor(() => expect(t.ops()).toEqual(['reply:card']))
    await t.end(['om_1', 'om_2'], { outcome: 'answered', prose: 'Summary.' })
    const before = t.ops().length
    await t.ask('om_3', 'thanks Sam')
    await t.end(['om_3'], quiet)
    expect(t.ops()).toHaveLength(before)
    expect(t.ops()).not.toContain('delete')
  })

  it('forgets two held messages answered by one turn, so the next one starts held', async () => {
    const t = await followedTopic()
    await t.ask('om_1', 'Sam, lunch?')
    await t.ask('om_2', 'at noon')
    await t.end(['om_1', 'om_2'], quiet)
    await t.ask('om_3', 'and the second one?')
    t.step('Reading notes')
    await vi.waitFor(() => expect(t.ops()).toEqual(['reply:card']))
  })

  it('after a restart a silent turn still leaves nothing, and an answer still posts', async () => {
    const t = await followedTopic()
    await t.ask('om_1', 'Sam, lunch?')
    await t.restart()
    await t.end(['om_1'], quiet)
    expect(t.ops()).toEqual([])
    await t.ask('om_2', 'and the second one?')
    await t.restart()
    await t.end(['om_2'], { outcome: 'answered', prose: 'Green.' })
    expect(t.ops()).toEqual(['reply:other'])
  })

  it('says a mention reached the assistant, and nothing on the other messages', async () => {
    const t = await followedTopic()
    const line = 'They @mentioned you: this message is addressed to you.'
    expect((await t.ask('om_1', 'look at this', true)).asker?.note).toBe(line)
    expect((await t.ask('om_2', 'Sam, lunch?')).asker?.note).toBeUndefined()
  })
})
