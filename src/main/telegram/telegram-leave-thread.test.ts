import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import type { ConnectorContextItem } from '../../shared/connectors/connector-cloud-contract'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { BotSchema, type Bot } from '../../shared/bot-types'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { threadMuteSaves } from '../connector-cloud/connector-thread-mute-saves'
import {
  installLeaveLines,
  leaveLineReplyId,
  leaveLines,
  THREAD_LEFT_LINE
} from '../external-conversations/external-conversation-leave-lines'
import { readThreadMute } from '../external-conversations/external-conversation-link-writes'
import { writeLink } from '../external-conversations/external-conversation-links'
import {
  enqueueLocalPostRow,
  localReplyAccount
} from '../external-conversations/local-connector-replies'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { installLocalThreadMute } from '../local-connectors/admission'
import { closeTestStores, createStore, testState } from '../persistence/persistence-test-harness'
import { CONNECTOR_LEAVE_THREAD_METHOD } from '../runtime/rpc/methods/connector-leave-thread'
import { FakeTelegramServer } from './__tests__/fake-telegram-server'
import { telegramConversationExternalId } from './telegram-addressing'
import { TelegramCredentialStore } from './telegram-credential-store'
import { TelegramHostService } from './telegram-host-service'
import { TelegramStateStore } from './telegram-state-store'

const journalState = vi.hoisted((): { items: unknown[] } => ({ items: [] }))
vi.mock('../bots/bot-session-tabs', () => ({
  botOfSession: (_bots: unknown, sessionId: string) =>
    sessionId === 'sess-scout'
      ? { id: 'bot-scout', name: 'Scout' }
      : sessionId === 'sess-pip'
        ? { id: 'bot-pip', name: 'Pip' }
        : null
}))
vi.mock('../bots/bot-chat-session', () => ({
  requireStructuredHost: async () => ({
    journalReads: async () => ({
      operationWindow: async () => ({ snapshot: { items: journalState.items, submissions: [] } })
    })
  })
}))

const FIXED_NOW_MS = 1_700_000_000_000
const FIXED_NOW_SEC = Math.floor(FIXED_NOW_MS / 1000)
const SCOUT_TOKEN = `800101:TEST_ONLY_scout_${'x'.repeat(22)}`
const PIP_TOKEN = `800202:TEST_ONLY_pip_${'x'.repeat(22)}`

function makeBot(id: string, name: string, telegramBotId: string): Bot {
  return BotSchema.parse({
    id,
    name,
    hostId: 'local',
    folder: name.toLowerCase(),
    folderWorkspaceId: `ws-${id}`,
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [{ source: 'telegram', workspaceId: telegramBotId, id: '6002', name: 'Daniel' }],
    slack: null,
    linear: null,
    github: null,
    createdAt: FIXED_NOW_MS,
    updatedAt: FIXED_NOW_MS
  })
}

describe('TelegramHostService leave-thread end-to-end', () => {
  const dirs: string[] = []
  let fake: FakeTelegramServer
  const services: TelegramHostService[] = []

  beforeEach(async () => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-tg-leave-store-'))
    dirs.push(testState.dir)
    fake = new FakeTelegramServer()
    await fake.start()
  })

  afterEach(async () => {
    installLeaveLines(null)
    installLocalThreadMute('telegram', null)
    vi.restoreAllMocks()
    for (const s of services.splice(0)) {
      s.stop()
      await s.poller.stopAll()
      await s.stateStore.flush().catch(() => undefined)
    }
    await fake.close()
    await closeTestStores()
    for (const d of dirs.splice(0)) {
      rmSync(d, { recursive: true, force: true })
    }
  })

  it('supports forum topics and reply chains: leave, ignore unmentioned, keep other bot active, resume on @mention or direct reply with context, survive restart, and refuse DMs/private topics', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-tg-leave-e2e-'))
    dirs.push(dir)
    const store = createStore()
    const group = store.createProjectGroup({
      name: 'Bots',
      parentPath: dir,
      connectionId: null,
      parentGroupId: null,
      createdFrom: 'manual'
    })
    const folder = store.createFolderWorkspace({ projectGroupId: group.id, folderPath: dir })
    const scope = { worktreeId: folderWorkspaceKey(folder.id), sshHostId: null }

    fake.registerBot(SCOUT_TOKEN, {
      id: 800101,
      is_bot: true,
      first_name: 'Scout',
      username: 'scout_orca_bot'
    })
    fake.registerBot(PIP_TOKEN, {
      id: 800202,
      is_bot: true,
      first_name: 'Pip',
      username: 'pip_orca_bot'
    })

    const bots = [makeBot('bot-scout', 'Scout', '800101'), makeBot('bot-pip', 'Pip', '800202')]
    const starts: { externalId: string; prompt: string; context: ConnectorContextItem[] }[] = []
    const sends: { externalId: string; text: string; context: ConnectorContextItem[] }[] = []
    const rows: JournalConnectorReplyRow[] = []

    const journal: ConnectorReplyJournal = {
      read: async () => [...rows],
      readOwed: async (account) =>
        rows.filter((r) => r.account === account && r.fill !== undefined),
      fillOutcomes: async () => true,
      enqueueFilled: async (entry) => {
        if (rows.some((r) => r.account === entry.account && r.deliveryId === entry.deliveryId)) {
          return false
        }
        rows.push({
          account: entry.account,
          deliveryId: entry.deliveryId,
          conversation: entry.conversation,
          sessionId: entry.sessionId,
          epoch: 'e-1',
          messageId: 'm-1',
          queued: false,
          fill: {
            answerDeliveryId: entry.deliveryId,
            prose: entry.prose,
            outcome: 'answered',
            filledAt: entry.filledAt
          }
        })
        return true
      },
      sent: async (keys) => {
        for (const k of keys) {
          const idx = rows.findIndex(
            (r) => r.account === k.account && r.deliveryId === k.deliveryId
          )
          if (idx !== -1) {
            rows.splice(idx, 1)
          }
        }
      }
    }

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: offline E2E seam stub.
    const seam = {
      receipts: { known: () => false },
      watch: () => () => {},
      linkedChat: (key: { externalId: string }) =>
        starts.some((s) => s.externalId === key.externalId)
          ? { sessionId: 'sess-scout', worktreeId: 'ws-bot-scout' }
          : null,
      start: async (
        _h: unknown,
        key: { source: 'telegram'; externalId: string },
        _d: string,
        opts: { prompt: string; asker?: { context?: ConnectorContextItem[] } }
      ) => {
        starts.push({
          externalId: key.externalId,
          prompt: opts.prompt,
          context: opts.asker?.context ?? []
        })
        return { conversation: key, initial: { outcome: 'accepted' as const } }
      },
      send: async (
        _h: unknown,
        key: { externalId: string },
        _d: string,
        opts: { text: string; asker?: { context?: ConnectorContextItem[] } }
      ) => {
        sends.push({
          externalId: key.externalId,
          text: opts.text,
          context: opts.asker?.context ?? []
        })
        return { outcome: 'accepted' as const }
      },
      answer: async () => ({ outcome: 'accepted' as const }),
      cancel: async () => ({ outcome: 'accepted' as const })
    } as unknown as ExternalConversationSeam

    const credStore = new TelegramCredentialStore(join(dir, 'bots.enc'))
    let activeStore = store
    const makeService = () => {
      installLocalThreadMute('telegram', {
        isMuted: (externalId) => {
          const entry = readThreadMute(activeStore, { source: 'telegram', externalId })
          return typeof entry === 'object' && entry !== null && entry.muted
        },
        unmute: (externalId) =>
          threadMuteSaves(activeStore)({ source: 'telegram', externalId }, false)
      })
      const svc = new TelegramHostService({
        userDataPath: dir,
        getBots: () => bots,
        credentialStore: credStore,
        stateStore: new TelegramStateStore(join(dir, 'state.json')),
        seam: () => seam,
        host: () => ({}),
        replyJournal: () => journal,
        isEnabled: () => true,
        apiBaseUrl: fake.baseUrl,
        now: () => FIXED_NOW_MS
      })
      services.push(svc)
      return svc
    }

    let host = makeService()
    const lines = leaveLines({
      store,
      cloud: () => null,
      localReply: async (link, turnId, text) => {
        const account = localReplyAccount(link)
        if (!account) {
          return false
        }
        const saved = await enqueueLocalPostRow(journal, {
          account,
          postId: leaveLineReplyId(link, turnId),
          conversation: { source: link.source, externalId: link.externalId },
          sessionId: link.sessionId,
          text
        })
        if (saved) {
          host.repliesFilled()
        }
        return saved
      }
    })
    installLeaveLines(lines)
    await host.start()
    await host.attachBot({
      telegramBotId: '800101',
      botToken: SCOUT_TOKEN,
      botUsername: 'scout_orca_bot',
      botName: 'Scout',
      botId: 'bot-scout',
      ownerUserId: '5001',
      ownerName: 'Maya',
      canReadAllGroupMessages: true,
      updatedAt: '2026-12-09T00:00:00.000Z'
    })
    await host.attachBot({
      telegramBotId: '800202',
      botToken: PIP_TOKEN,
      botUsername: 'pip_orca_bot',
      botName: 'Pip',
      botId: 'bot-pip',
      ownerUserId: '5001',
      ownerName: 'Maya',
      canReadAllGroupMessages: true,
      updatedAt: '2026-12-09T00:00:00.000Z'
    })

    const leaveRpc = (targetExternalId: string, turnId: number) => {
      journalState.items = [
        {
          itemId: 'u1',
          revision: 1,
          sequence: 1,
          observedAt: 1,
          body: {
            kind: 'message',
            role: 'user',
            text: 'leave this thread',
            origin: 'connector',
            connectorConversation: { source: 'telegram', externalId: targetExternalId },
            asker: { role: 'member', place: { kind: 'group_message', id: '-100777' } },
            leaveEligible: true
          }
        },
        {
          itemId: 't1',
          revision: 1,
          sequence: 2,
          observedAt: 2,
          body: { kind: 'turn', turnId: 'p1', state: 'running', userItemId: 'u1' }
        }
      ]
      return CONNECTOR_LEAVE_THREAD_METHOD.handler(
        { sessionId: 'sess-scout' },
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test runtime with only leave-thread deps.
        {
          runtime: {
            bots: { enabled: () => true },
            lookAround: { botOfTidyUp: () => null, botOfLook: () => null },
            requireStore: () => activeStore,
            getExternalConversationSeam: () => ({
              replyTarget: () => ({
                key: { source: 'telegram', externalId: targetExternalId },
                turnId
              }),
              queued: async (_key: unknown, work: (signal: AbortSignal) => Promise<unknown>) => {
                await work(new AbortController().signal)
                return undefined
              }
            })
          },
          orchestrationCaller: { sessionId: 'sess-scout' }
        } as unknown as Parameters<typeof CONNECTOR_LEAVE_THREAD_METHOD.handler>[1]
      )
    }

    const forumChat = { id: -100777, type: 'supergroup' as const, is_forum: true, title: 'Ops' }
    const member = { id: 6002, is_bot: false, first_name: 'Daniel', username: 'daniel' }

    // === A) Forum topic ===
    fake.pushUpdate(SCOUT_TOKEN, {
      message: {
        message_id: 20,
        date: FIXED_NOW_SEC,
        chat: forumChat,
        from: member,
        is_topic_message: true,
        message_thread_id: 42,
        text: '@scout_orca_bot check deploy'
      }
    })
    fake.pushUpdate(PIP_TOKEN, {
      message: {
        message_id: 20,
        date: FIXED_NOW_SEC,
        chat: forumChat,
        from: member,
        is_topic_message: true,
        message_thread_id: 42,
        text: '@pip_orca_bot check deploy'
      }
    })
    await vi.waitFor(() => expect(starts).toHaveLength(2))
    const scoutTopicId = telegramConversationExternalId({
      telegramBotId: '800101',
      chatId: -100777,
      kind: 'topic',
      threadId: 42
    })
    const pipTopicId = telegramConversationExternalId({
      telegramBotId: '800202',
      chatId: -100777,
      kind: 'topic',
      threadId: 42
    })
    writeLink(store, scope, {
      source: 'telegram',
      externalId: scoutTopicId,
      sessionId: 'sess-scout',
      agent: 'claude',
      paneKey: 'pane-scout-topic',
      bot: { kind: 'bot', botId: 'bot-scout' },
      createdAt: 1
    })
    await store.flushPendingOrThrowAsync()

    // Leave topic -> Orca posts THREAD_LEFT_LINE to topic 42.
    expect(await leaveRpc(scoutTopicId, 2001)).toEqual({ ok: true })
    lines.post({ source: 'telegram', externalId: scoutTopicId, sessionId: 'sess-scout' }, 2001)
    await vi.waitFor(() =>
      expect(
        fake.recordedCalls.some(
          (c) =>
            c.token === SCOUT_TOKEN &&
            c.method === 'sendMessage' &&
            c.body.message_thread_id === 42 &&
            String(c.body.text).includes(THREAD_LEFT_LINE)
        )
      ).toBe(true)
    )

    // Unmentioned message in topic 42: Scout ignores it, Pip still wakes.
    fake.pushUpdate(SCOUT_TOKEN, {
      message: {
        message_id: 21,
        date: FIXED_NOW_SEC + 1,
        chat: forumChat,
        from: member,
        is_topic_message: true,
        message_thread_id: 42,
        text: 'humans chatting in topic while Scout is left'
      }
    })
    fake.pushUpdate(PIP_TOKEN, {
      message: {
        message_id: 21,
        date: FIXED_NOW_SEC + 1,
        chat: forumChat,
        from: member,
        is_topic_message: true,
        message_thread_id: 42,
        text: 'humans chatting in topic while Scout is left'
      }
    })
    await vi.waitFor(() =>
      expect(
        sends.some((s) => s.externalId === pipTopicId && s.text.includes('Scout is left'))
      ).toBe(true)
    )
    expect(sends.some((s) => s.externalId === scoutTopicId)).toBe(false)

    // @mention resumes Scout with intermediate context.
    fake.pushUpdate(SCOUT_TOKEN, {
      message: {
        message_id: 22,
        date: FIXED_NOW_SEC + 2,
        chat: forumChat,
        from: member,
        is_topic_message: true,
        message_thread_id: 42,
        text: '@scout_orca_bot catch up'
      }
    })
    await vi.waitFor(() =>
      expect(sends.some((s) => s.externalId === scoutTopicId && s.text === 'catch up')).toBe(true)
    )
    const resumedTopic = sends.find((s) => s.externalId === scoutTopicId && s.text === 'catch up')!
    expect(
      resumedTopic.context
        .filter((c): c is Extract<ConnectorContextItem, { text: string }> => 'text' in c)
        .map((c) => c.text)
    ).toEqual(['humans chatting in topic while Scout is left'])

    // Leave topic again -> restart service + store -> unmentioned still ignored -> direct reply resumes with unreadable marker.
    expect(await leaveRpc(scoutTopicId, 2002)).toEqual({ ok: true })
    host.stop()
    await host.poller.stopAll()
    await host.stateStore.flush()
    await closeTestStores()
    activeStore = createStore()
    host = makeService()
    await host.start()

    fake.pushUpdate(SCOUT_TOKEN, {
      message: {
        message_id: 23,
        date: FIXED_NOW_SEC + 3,
        chat: forumChat,
        from: member,
        is_topic_message: true,
        message_thread_id: 42,
        text: 'ignored after restart'
      }
    })
    fake.pushUpdate(PIP_TOKEN, {
      message: {
        message_id: 23,
        date: FIXED_NOW_SEC + 3,
        chat: forumChat,
        from: member,
        is_topic_message: true,
        message_thread_id: 42,
        text: 'ignored after restart'
      }
    })
    await vi.waitFor(() =>
      expect(
        sends.some((s) => s.externalId === pipTopicId && s.text === 'ignored after restart')
      ).toBe(true)
    )

    // Direct reply to Scout's own message resumes the topic.
    fake.pushUpdate(SCOUT_TOKEN, {
      message: {
        message_id: 24,
        date: FIXED_NOW_SEC + 4,
        chat: forumChat,
        from: member,
        is_topic_message: true,
        message_thread_id: 42,
        reply_to_message: {
          message_id: 1000,
          date: FIXED_NOW_SEC + 1,
          chat: forumChat,
          from: { id: 800101, is_bot: true, first_name: 'Scout', username: 'scout_orca_bot' },
          text: THREAD_LEFT_LINE
        },
        text: 'direct reply brings you back'
      }
    })
    await vi.waitFor(() =>
      expect(
        sends.some(
          (s) => s.externalId === scoutTopicId && s.text === 'direct reply brings you back'
        )
      ).toBe(true)
    )
    expect(
      sends.some((s) => s.externalId === scoutTopicId && s.text === 'ignored after restart')
    ).toBe(false)
    const afterRestart = sends.find(
      (s) => s.externalId === scoutTopicId && s.text === 'direct reply brings you back'
    )!
    expect(afterRestart.context[0]).toEqual({ kind: 'unreadable' })

    // Leave topic again, detach + re-attach Scout (clears local thread record while link stays muted).
    // Must NOT unmute on: unmentioned message with no record, quoted mention, or unauthorized @mention.
    expect(await leaveRpc(scoutTopicId, 2006)).toEqual({ ok: true })
    await host.detachBot('800101')
    await host.attachBot({
      telegramBotId: '800101',
      botToken: SCOUT_TOKEN,
      botUsername: 'scout_orca_bot',
      botName: 'Scout',
      botId: 'bot-scout',
      ownerUserId: '5001',
      ownerName: 'Maya',
      canReadAllGroupMessages: true,
      updatedAt: '2026-12-09T00:00:00.000Z'
    })
    const stranger = { id: 9999, is_bot: false, first_name: 'Stranger', username: 'stranger' }
    fake.pushUpdate(SCOUT_TOKEN, {
      message: {
        message_id: 241,
        date: FIXED_NOW_SEC + 5,
        chat: forumChat,
        from: member,
        is_topic_message: true,
        message_thread_id: 42,
        text: 'unmentioned with no record'
      }
    })
    fake.pushUpdate(SCOUT_TOKEN, {
      message: {
        message_id: 242,
        date: FIXED_NOW_SEC + 5,
        chat: forumChat,
        from: member,
        is_topic_message: true,
        message_thread_id: 42,
        reply_to_message: {
          message_id: 20,
          date: FIXED_NOW_SEC,
          chat: forumChat,
          from: member,
          text: '@scout_orca_bot check deploy'
        },
        text: 'quoting that earlier mention'
      }
    })
    fake.pushUpdate(SCOUT_TOKEN, {
      message: {
        message_id: 243,
        date: FIXED_NOW_SEC + 5,
        chat: forumChat,
        from: stranger,
        is_topic_message: true,
        message_thread_id: 42,
        text: '@scout_orca_bot stranger mention'
      }
    })
    await vi.waitFor(() =>
      expect(
        fake.recordedCalls.some(
          (c) =>
            c.token === SCOUT_TOKEN &&
            c.method === 'sendMessage' &&
            JSON.stringify(c.body).includes('"message_id":243')
        )
      ).toBe(true)
    )
    expect(
      readThreadMute(activeStore, { source: 'telegram', externalId: scoutTopicId })
    ).toMatchObject({ muted: true })
    expect(
      [...starts.map((s) => s.prompt), ...sends.map((s) => s.text)].some(
        (t) =>
          t.includes('unmentioned with no record') ||
          t.includes('quoting that earlier mention') ||
          t.includes('stranger mention')
      )
    ).toBe(false)

    // Authorized @mention brings Scout back and unmutes so the next unmentioned message wakes Scout.
    fake.pushUpdate(SCOUT_TOKEN, {
      message: {
        message_id: 25,
        date: FIXED_NOW_SEC + 6,
        chat: forumChat,
        from: member,
        is_topic_message: true,
        message_thread_id: 42,
        text: '@scout_orca_bot come back after reconnect'
      }
    })
    await vi.waitFor(() =>
      expect(
        starts.some(
          (s) => s.externalId === scoutTopicId && s.prompt === 'come back after reconnect'
        )
      ).toBe(true)
    )
    const reopenedStart = starts.find(
      (s) => s.externalId === scoutTopicId && s.prompt === 'come back after reconnect'
    )
    expect(reopenedStart?.context).toContainEqual({ kind: 'unreadable' })
    expect(
      readThreadMute(activeStore, { source: 'telegram', externalId: scoutTopicId })
    ).toMatchObject({ muted: false })
    fake.pushUpdate(SCOUT_TOKEN, {
      message: {
        message_id: 26,
        date: FIXED_NOW_SEC + 7,
        chat: forumChat,
        from: member,
        is_topic_message: true,
        message_thread_id: 42,
        text: 'unmentioned after reconnect resume'
      }
    })
    await vi.waitFor(() =>
      expect(
        sends.some(
          (s) => s.externalId === scoutTopicId && s.text === 'unmentioned after reconnect resume'
        )
      ).toBe(true)
    )

    // === B) Reply chain in a regular group ===
    const plainGroup = { id: -100888, type: 'supergroup' as const, title: 'Deploys' }
    fake.pushUpdate(SCOUT_TOKEN, {
      message: {
        message_id: 50,
        date: FIXED_NOW_SEC + 10,
        chat: plainGroup,
        from: member,
        text: '@scout_orca_bot check chain'
      }
    })
    await vi.waitFor(() => expect(starts.some((s) => s.prompt === 'check chain')).toBe(true))
    const chainExtId = starts.find((s) => s.prompt === 'check chain')!.externalId
    writeLink(activeStore, scope, {
      source: 'telegram',
      externalId: chainExtId,
      sessionId: 'sess-scout',
      agent: 'claude',
      paneKey: 'pane-scout-chain',
      bot: { kind: 'bot', botId: 'bot-scout' },
      createdAt: 2
    })
    await activeStore.flushPendingOrThrowAsync()

    expect(await leaveRpc(chainExtId, 2003)).toEqual({ ok: true })
    const replyToRoot = {
      message_id: 50,
      date: FIXED_NOW_SEC + 10,
      chat: plainGroup,
      from: member,
      text: '@scout_orca_bot check chain'
    }
    // Another chain in the same group must not reach the left chain's context when it reopens.
    fake.pushUpdate(SCOUT_TOKEN, {
      message: {
        ...replyToRoot,
        message_id: 510,
        reply_to_message: { ...replyToRoot, message_id: 49 },
        text: 'reply in another chain'
      }
    })
    // Unmentioned reply to human message 50 in the chain is ignored, yet stays linked to the chain.
    fake.pushUpdate(SCOUT_TOKEN, {
      message: {
        message_id: 51,
        date: FIXED_NOW_SEC + 11,
        chat: plainGroup,
        from: member,
        reply_to_message: replyToRoot,
        text: 'side chat on the chain'
      }
    })
    // @mention replying directly to the IGNORED message 51 brings back the SAME left conversation with msg 51 in context.
    fake.pushUpdate(SCOUT_TOKEN, {
      message: {
        message_id: 52,
        date: FIXED_NOW_SEC + 12,
        chat: plainGroup,
        from: member,
        reply_to_message: {
          message_id: 51,
          date: FIXED_NOW_SEC + 11,
          chat: plainGroup,
          from: member,
          text: 'side chat on the chain'
        },
        text: '@scout_orca_bot jump back in'
      }
    })
    await vi.waitFor(() =>
      expect(sends.some((s) => s.externalId === chainExtId && s.text === 'jump back in')).toBe(true)
    )
    expect(starts.some((s) => s.prompt === 'jump back in')).toBe(false)
    expect(
      sends.some((s) => s.externalId === chainExtId && s.text === 'side chat on the chain')
    ).toBe(false)
    const resumedChain = sends.find(
      (s) => s.externalId === chainExtId && s.text === 'jump back in'
    )!
    expect(
      resumedChain.context
        .filter((c): c is Extract<ConnectorContextItem, { text: string }> => 'text' in c)
        .map((c) => c.text)
    ).toEqual(['side chat on the chain', 'side chat on the chain'])

    // Leave chain again -> ignored 2-item album binds every item id, so replying to item 2 reopens the same chain.
    expect(await leaveRpc(chainExtId, 2007)).toEqual({ ok: true })
    const photoOf = (id: string) => [
      { file_id: id, file_unique_id: `u-${id}`, width: 10, height: 10 }
    ]
    fake.pushUpdate(SCOUT_TOKEN, {
      message: {
        message_id: 53,
        date: FIXED_NOW_SEC + 13,
        chat: plainGroup,
        from: member,
        media_group_id: 'alb-left',
        photo: photoOf('f53'),
        caption: 'left album caption',
        reply_to_message: replyToRoot
      }
    })
    fake.pushUpdate(SCOUT_TOKEN, {
      message: {
        message_id: 54,
        date: FIXED_NOW_SEC + 13,
        chat: plainGroup,
        from: member,
        media_group_id: 'alb-left',
        photo: photoOf('f54'),
        reply_to_message: replyToRoot
      }
    })
    fake.pushUpdate(SCOUT_TOKEN, {
      message: {
        message_id: 55,
        date: FIXED_NOW_SEC + 14,
        chat: plainGroup,
        from: member,
        reply_to_message: {
          message_id: 54,
          date: FIXED_NOW_SEC + 13,
          chat: plainGroup,
          from: member
        },
        text: '@scout_orca_bot back via second album item'
      }
    })
    await vi.waitFor(() =>
      expect(
        sends.some((s) => s.externalId === chainExtId && s.text === 'back via second album item')
      ).toBe(true)
    )
    expect(starts.some((s) => s.prompt === 'back via second album item')).toBe(false)
    expect(
      sends.some((s) => s.externalId === chainExtId && s.text.includes('left album caption'))
    ).toBe(false)
    expect(host.stateStore.findThreadByReply('800101', plainGroup.id, 54)?.conversationId).toBe(
      chainExtId
    )
    // Admitted 2-item album also binds every item id.
    fake.pushUpdate(SCOUT_TOKEN, {
      message: {
        message_id: 56,
        date: FIXED_NOW_SEC + 15,
        chat: plainGroup,
        from: member,
        media_group_id: 'alb-open',
        photo: photoOf('f56'),
        caption: 'open album follow-up',
        reply_to_message: replyToRoot
      }
    })
    fake.pushUpdate(SCOUT_TOKEN, {
      message: {
        message_id: 57,
        date: FIXED_NOW_SEC + 15,
        chat: plainGroup,
        from: member,
        media_group_id: 'alb-open',
        photo: photoOf('f57'),
        reply_to_message: replyToRoot
      }
    })
    await vi.waitFor(() =>
      expect(
        sends.some((s) => s.externalId === chainExtId && s.text.includes('open album follow-up'))
      ).toBe(true)
    )
    expect(host.stateStore.findThreadByReply('800101', plainGroup.id, 57)?.conversationId).toBe(
      chainExtId
    )

    // === C) Telegram DM and private chat topic refused with not_a_thread ===
    const dmExtId = telegramConversationExternalId({
      telegramBotId: '800101',
      chatId: 5001,
      kind: 'dm'
    })
    const privateTopicExtId = telegramConversationExternalId({
      telegramBotId: '800101',
      chatId: 5001,
      kind: 'topic',
      threadId: 9
    })
    for (const [idx, extId] of [dmExtId, privateTopicExtId].entries()) {
      writeLink(activeStore, scope, {
        source: 'telegram',
        externalId: extId,
        sessionId: 'sess-scout',
        agent: 'claude',
        paneKey: `pane-dm-${idx}`,
        bot: { kind: 'bot', botId: 'bot-scout' },
        createdAt: 3 + idx
      })
    }
    await activeStore.flushPendingOrThrowAsync()
    await expect(leaveRpc(dmExtId, 2004)).rejects.toMatchObject({ code: 'not_a_thread' })
    await expect(leaveRpc(privateTopicExtId, 2005)).rejects.toMatchObject({ code: 'not_a_thread' })
  })
})
