import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import type { ConnectorContextItem } from '../../shared/connectors/connector-cloud-contract'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { Bot } from '../../shared/bot-types'
import { makeTestBot } from '../bots/bot.test-fixture'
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
import type { ConversationWatchListener } from '../external-conversations/external-conversation-events'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { installLocalThreadMute } from '../local-connectors/admission'
import { closeTestStores, createStore, testState } from '../persistence/persistence-test-harness'
import { CONNECTOR_LEAVE_THREAD_METHOD } from '../runtime/rpc/methods/connector-leave-thread'
import { FakeLarkServer } from './__tests__/fake-lark-server'
import { LarkCredentialStore } from './lark-credential-store'
import { LarkHostService } from './lark-host-service'
import { larkConversationExternalId } from './lark-message-text'
import { LarkStateStore } from './lark-state-store'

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

const APP_SCOUT = 'cli_a1b2c3d4e5f60101'
const APP_PIP = 'cli_a1b2c3d4e5f60102'
const THREAD_ID = 'omt_leave_thread_1'
const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')

describe('LarkHostService leave-thread end-to-end', () => {
  const dirs: string[] = []
  const servers: FakeLarkServer[] = []
  const services: LarkHostService[] = []
  let previousSecretStore: PropertyDescriptor | undefined

  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-lark-leave-store-'))
    dirs.push(testState.dir)
    previousSecretStore = Object.getOwnPropertyDescriptor(globalThis, SECRET_STORE_SLOT)
    setSecretStore({
      isEncryptionAvailable: () => false,
      describeProtectionGap: () => null,
      encryptString: () => {
        throw new Error('unused')
      },
      decryptString: () => {
        throw new Error('unused')
      }
    })
  })

  afterEach(async () => {
    installLeaveLines(null)
    installLocalThreadMute('lark', null)
    vi.restoreAllMocks()
    Object.defineProperty(
      globalThis,
      SECRET_STORE_SLOT,
      previousSecretStore ?? { value: undefined, writable: true, configurable: true }
    )
    for (const s of services.splice(0)) {
      s.stop()
      await s.stateStore.flush()
    }
    for (const srv of servers.splice(0)) {
      await srv.close()
    }
    await closeTestStores()
    for (const d of dirs.splice(0)) {
      rmSync(d, { recursive: true, force: true })
    }
  })

  it('leaves a group thread, silences unmentioned replies, keeps another bot active, resumes with history, survives restart, and refuses DMs', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lark-leave-e2e-'))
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

    const server = new FakeLarkServer()
    servers.push(server)
    const baseUrl = await server.start()

    const threadMessages: Record<string, Record<string, unknown>[]> = {
      [THREAD_ID]: [
        {
          message_id: 'om_root_1',
          msg_type: 'text',
          create_time: '1000',
          sender: { id: 'ou_member_daniel', sender_type: 'user' },
          body: { content: JSON.stringify({ text: '@_user_1 start deploy check' }) }
        }
      ]
    }
    const scoutApp = {
      appId: APP_SCOUT,
      appSecret: 'sec_scout',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout',
      threadMessages
    }
    const pipApp = {
      appId: APP_PIP,
      appSecret: 'sec_pip',
      botOpenId: 'ou_bot_pip',
      botName: 'Pip',
      threadMessages
    }
    server.registerApp(scoutApp)
    server.registerApp(pipApp)

    const credStore = new LarkCredentialStore(join(dir, 'apps.enc'))
    await credStore.saveApp({
      appId: APP_SCOUT,
      appSecret: 'sec_scout',
      botId: 'bot-scout',
      region: 'lark',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout',
      ownerOpenId: 'ou_owner_maya'
    })
    await credStore.saveApp({
      appId: APP_PIP,
      appSecret: 'sec_pip',
      botId: 'bot-pip',
      region: 'lark',
      botOpenId: 'ou_bot_pip',
      botName: 'Pip',
      ownerOpenId: 'ou_owner_maya'
    })

    const bots: Bot[] = [
      makeTestBot({
        id: 'bot-scout',
        name: 'Scout',
        members: [
          { source: 'lark', workspaceId: APP_SCOUT, id: 'ou_member_daniel', name: 'Daniel' }
        ]
      }),
      makeTestBot({
        id: 'bot-pip',
        name: 'Pip',
        members: [{ source: 'lark', workspaceId: APP_PIP, id: 'ou_member_daniel', name: 'Daniel' }]
      })
    ]

    const linked = new Set<string>()
    const starts: { externalId: string; botId: string; prompt: string }[] = []
    const sends: {
      externalId: string
      text: string
      context: ConnectorContextItem[]
    }[] = []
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

    const listeners = new Set<ConversationWatchListener>()
    const makeService = (activeStore = store) => {
      installLocalThreadMute('lark', {
        isMuted: (externalId) => {
          const entry = readThreadMute(activeStore, { source: 'lark', externalId })
          return typeof entry === 'object' && entry !== null && entry.muted
        },
        unmute: (externalId) => threadMuteSaves(activeStore)({ source: 'lark', externalId }, false)
      })
      const stateStore = new LarkStateStore(join(dir, 'lark-state.json'))
      const svc = new LarkHostService({
        userDataPath: dir,
        getBots: () => bots,
        credentialStore: credStore,
        stateStore,
        seam: () => seam,
        host: () => ({}),
        replyJournal: () => journal,
        isEnabled: () => true,
        domainOverride: baseUrl,
        now: () => 1_700_000_020_000
      })
      services.push(svc)
      return svc
    }

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test seam with only the methods LarkBridge + leave RPC invoke.
    const seam = {
      watch: (_host: unknown, l: ConversationWatchListener) => {
        listeners.add(l)
        return () => listeners.delete(l)
      },
      linkedChat: (key: { externalId: string }) =>
        linked.has(key.externalId) ? { sessionId: 'sess-scout' } : null,
      start: async (
        _host: unknown,
        key: { externalId: string },
        _deliveryId: string,
        input: { target: { botId: string }; prompt: string },
        prepare?: () => Promise<unknown>
      ) => {
        await prepare?.()
        linked.add(key.externalId)
        starts.push({ externalId: key.externalId, botId: input.target.botId, prompt: input.prompt })
        return { conversation: key, initial: { outcome: 'accepted' as const } }
      },
      send: async (
        _host: unknown,
        key: { externalId: string },
        _deliveryId: string,
        msg: { text: string },
        prepare?: () => Promise<{ context: ConnectorContextItem[] }>
      ) => {
        const asker = await prepare?.()
        sends.push({
          externalId: key.externalId,
          text: msg.text,
          context: asker?.context ?? []
        })
        return { outcome: 'accepted' as const }
      },
      answer: async () => ({ outcome: 'accepted' as const }),
      cancel: async () => ({ outcome: 'accepted' as const })
    } as unknown as ExternalConversationSeam

    let service = makeService()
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
          service.repliesFilled()
        }
        return saved
      }
    })
    installLeaveLines(lines)

    await service.start()
    await server.waitForClient(APP_SCOUT)
    await server.waitForClient(APP_PIP)

    // 1) Both Scout and Pip join the same group thread via @mention.
    await server.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_member_daniel' }, sender_type: 'user' },
      message: {
        message_id: 'om_root_1',
        thread_id: THREAD_ID,
        chat_id: 'oc_group_1',
        chat_type: 'group',
        create_time: '1000',
        message_type: 'text',
        content: JSON.stringify({ text: '@_user_1 start deploy check' }),
        mentions: [{ key: '@_user_1', id: { open_id: 'ou_bot_scout' }, name: 'Scout' }]
      }
    })
    await server.pushEvent(APP_PIP, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_member_daniel' }, sender_type: 'user' },
      message: {
        message_id: 'om_root_1',
        thread_id: THREAD_ID,
        chat_id: 'oc_group_1',
        chat_type: 'group',
        create_time: '1000',
        message_type: 'text',
        content: JSON.stringify({ text: '@_user_1 start deploy check' }),
        mentions: [{ key: '@_user_1', id: { open_id: 'ou_bot_pip' }, name: 'Pip' }]
      }
    })
    await vi.waitFor(() => expect(starts).toHaveLength(2))

    const scoutExtId = larkConversationExternalId(APP_SCOUT, THREAD_ID)
    const pipExtId = larkConversationExternalId(APP_PIP, THREAD_ID)
    writeLink(store, scope, {
      source: 'lark',
      externalId: scoutExtId,
      sessionId: 'sess-scout',
      agent: 'claude',
      paneKey: 'pane-scout',
      bot: { kind: 'bot', botId: 'bot-scout' },
      createdAt: 1
    })
    await store.flushPendingOrThrowAsync()

    // 2) Daniel asks Scout to leave this thread -> RPC succeeds and Orca posts THREAD_LEFT_LINE.
    const TURN_ID = 10_001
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
          connectorConversation: { source: 'lark', externalId: scoutExtId },
          asker: { role: 'member', place: { kind: 'channel', id: 'oc_group_1' } },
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
    const leaveRpc = (targetExternalId: string) =>
      CONNECTOR_LEAVE_THREAD_METHOD.handler(
        { sessionId: 'sess-scout' },
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test runtime with only leave-thread deps.
        {
          runtime: {
            bots: { enabled: () => true },
            lookAround: { botOfTidyUp: () => null, botOfLook: () => null },
            requireStore: () => store,
            larkHost: service,
            getExternalConversationSeam: () => ({
              replyTarget: () => ({
                key: { source: 'lark', externalId: targetExternalId },
                turnId: TURN_ID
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

    expect(await leaveRpc(scoutExtId)).toEqual({ ok: true })
    lines.post({ source: 'lark', externalId: scoutExtId, sessionId: 'sess-scout' }, TURN_ID)
    await vi.waitFor(() =>
      expect(
        server.ops.some(
          (op) =>
            op.kind === 'reply' &&
            op.targetId === 'om_root_1' &&
            op.content?.includes(THREAD_LEFT_LINE)
        )
      ).toBe(true)
    )

    // 3) Unmentioned reply in the left thread: Scout ignores it, Pip is unaffected and still woken.
    threadMessages[THREAD_ID]!.push({
      message_id: 'om_while_left',
      msg_type: 'text',
      create_time: '2000',
      sender: { id: 'ou_member_daniel', sender_type: 'user' },
      body: { content: JSON.stringify({ text: 'humans talking while Scout is away' }) }
    })
    await server.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_member_daniel' }, sender_type: 'user' },
      message: {
        message_id: 'om_while_left',
        thread_id: THREAD_ID,
        chat_id: 'oc_group_1',
        chat_type: 'group',
        create_time: '2000',
        message_type: 'text',
        content: JSON.stringify({ text: 'humans talking while Scout is away' })
      }
    })
    await server.pushEvent(APP_PIP, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_member_daniel' }, sender_type: 'user' },
      message: {
        message_id: 'om_while_left',
        thread_id: THREAD_ID,
        chat_id: 'oc_group_1',
        chat_type: 'group',
        create_time: '2000',
        message_type: 'text',
        content: JSON.stringify({ text: 'humans talking while Scout is away' })
      }
    })
    await vi.waitFor(() =>
      expect(
        sends.some((s) => s.externalId === pipExtId && s.text.includes('while Scout is away'))
      ).toBe(true)
    )
    expect(sends.some((s) => s.externalId === scoutExtId)).toBe(false)

    // 4) Restart LarkHostService & workspace store: left state persists on the link; unmentioned reply still ignored.
    service.stop()
    await service.stateStore.flush()
    await closeTestStores()
    const reopenedStore = createStore()
    service = makeService(reopenedStore)
    await service.start()
    await server.waitForClient(APP_SCOUT)
    await server.waitForClient(APP_PIP)

    threadMessages[THREAD_ID]!.push({
      message_id: 'om_after_restart',
      msg_type: 'text',
      create_time: '3000',
      sender: { id: 'ou_member_daniel', sender_type: 'user' },
      body: { content: JSON.stringify({ text: 'another human note after restart' }) }
    })
    await server.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_member_daniel' }, sender_type: 'user' },
      message: {
        message_id: 'om_after_restart',
        thread_id: THREAD_ID,
        chat_id: 'oc_group_1',
        chat_type: 'group',
        create_time: '3000',
        message_type: 'text',
        content: JSON.stringify({ text: 'another human note after restart' })
      }
    })
    // Push a Pip event as a fence so Scout's WS event has finished processing.
    await server.pushEvent(APP_PIP, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_member_daniel' }, sender_type: 'user' },
      message: {
        message_id: 'om_after_restart',
        thread_id: THREAD_ID,
        chat_id: 'oc_group_1',
        chat_type: 'group',
        create_time: '3000',
        message_type: 'text',
        content: JSON.stringify({ text: 'another human note after restart' })
      }
    })
    await vi.waitFor(() =>
      expect(sends.some((s) => s.externalId === pipExtId && s.text.includes('after restart'))).toBe(
        true
      )
    )
    expect(sends.some((s) => s.externalId === scoutExtId)).toBe(false)

    // 5) @mention resumes Scout with intermediate messages as context, and subsequent unmentioned replies wake it again.
    threadMessages[THREAD_ID]!.push({
      message_id: 'om_resume',
      msg_type: 'text',
      create_time: '4000',
      sender: { id: 'ou_member_daniel', sender_type: 'user' },
      body: { content: JSON.stringify({ text: '@_user_1 catch up please' }) }
    })
    await server.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_member_daniel' }, sender_type: 'user' },
      message: {
        message_id: 'om_resume',
        thread_id: THREAD_ID,
        chat_id: 'oc_group_1',
        chat_type: 'group',
        create_time: '4000',
        message_type: 'text',
        content: JSON.stringify({ text: '@_user_1 catch up please' }),
        mentions: [{ key: '@_user_1', id: { open_id: 'ou_bot_scout' }, name: 'Scout' }]
      }
    })
    await vi.waitFor(() =>
      expect(sends.some((s) => s.externalId === scoutExtId && s.text === 'catch up please')).toBe(
        true
      )
    )
    const resumed = sends.find((s) => s.externalId === scoutExtId && s.text === 'catch up please')!
    const contextTexts = resumed.context
      .filter((c): c is Extract<ConnectorContextItem, { text: string }> => 'text' in c)
      .map((c) => c.text)
    expect(contextTexts).toEqual([
      'humans talking while Scout is away',
      'another human note after restart'
    ])

    await server.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_member_daniel' }, sender_type: 'user' },
      message: {
        message_id: 'om_post_resume',
        thread_id: THREAD_ID,
        chat_id: 'oc_group_1',
        chat_type: 'group',
        create_time: '5000',
        message_type: 'text',
        content: JSON.stringify({ text: 'unmentioned follow-up after resume' })
      }
    })
    await vi.waitFor(() =>
      expect(
        sends.some(
          (s) => s.externalId === scoutExtId && s.text === 'unmentioned follow-up after resume'
        )
      ).toBe(true)
    )

    // 5b) Leave again, drop Lark's local thread record (cap eviction / reconnect).
    // Must NOT unmute on: unmentioned message with no record, unauthorized @mention, or quoted mention.
    await threadMuteSaves(reopenedStore)({ source: 'lark', externalId: scoutExtId }, true, 1002)
    service.stateStore.purgeApp(APP_SCOUT)
    await server.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_member_daniel' }, sender_type: 'user' },
      message: {
        message_id: 'om_drop_unmentioned',
        thread_id: THREAD_ID,
        chat_id: 'oc_group_1',
        chat_type: 'group',
        create_time: '5500',
        message_type: 'text',
        content: JSON.stringify({ text: 'unmentioned with no record' })
      }
    })
    await server.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_member_daniel' }, sender_type: 'user' },
      message: {
        message_id: 'om_quoted_mention',
        thread_id: THREAD_ID,
        root_id: 'om_root_1',
        parent_id: 'om_root_1',
        chat_id: 'oc_group_1',
        chat_type: 'group',
        create_time: '5600',
        message_type: 'text',
        content: JSON.stringify({ text: '> @Scout check deploy\nstill talking' })
      }
    })
    await server.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_stranger' }, sender_type: 'user' },
      message: {
        message_id: 'om_unauth_mention',
        thread_id: THREAD_ID,
        chat_id: 'oc_group_1',
        chat_type: 'group',
        create_time: '5700',
        message_type: 'text',
        content: JSON.stringify({ text: '@_user_1 come back stranger' }),
        mentions: [{ key: '@_user_1', id: { open_id: 'ou_bot_scout' }, name: 'Scout' }]
      }
    })
    await vi.waitFor(() =>
      expect(
        server.ops.some((op) => op.kind === 'reply' && op.targetId === 'om_unauth_mention')
      ).toBe(true)
    )
    expect(readThreadMute(reopenedStore, { source: 'lark', externalId: scoutExtId })).toMatchObject(
      { muted: true }
    )
    expect(
      sends.some(
        (s) =>
          s.externalId === scoutExtId &&
          (s.text.includes('unmentioned with no record') ||
            s.text.includes('still talking') ||
            s.text.includes('come back stranger'))
      )
    ).toBe(false)

    // Authorized @mention brings Scout back and unmutes so next unmentioned message wakes Scout.
    await server.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_member_daniel' }, sender_type: 'user' },
      message: {
        message_id: 'om_reconnect_mention',
        thread_id: THREAD_ID,
        chat_id: 'oc_group_1',
        chat_type: 'group',
        create_time: '6000',
        message_type: 'text',
        content: JSON.stringify({ text: '@_user_1 come back after drop' }),
        mentions: [{ key: '@_user_1', id: { open_id: 'ou_bot_scout' }, name: 'Scout' }]
      }
    })
    await vi.waitFor(() =>
      expect(
        sends.some((s) => s.externalId === scoutExtId && s.text === 'come back after drop')
      ).toBe(true)
    )
    expect(readThreadMute(reopenedStore, { source: 'lark', externalId: scoutExtId })).toMatchObject(
      { muted: false }
    )
    await server.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_member_daniel' }, sender_type: 'user' },
      message: {
        message_id: 'om_reconnect_followup',
        thread_id: THREAD_ID,
        chat_id: 'oc_group_1',
        chat_type: 'group',
        create_time: '7000',
        message_type: 'text',
        content: JSON.stringify({ text: 'unmentioned after reconnect resume' })
      }
    })
    await vi.waitFor(() =>
      expect(
        sends.some(
          (s) => s.externalId === scoutExtId && s.text === 'unmentioned after reconnect resume'
        )
      ).toBe(true)
    )

    // 6) Lark DMs (oc_* and open_id:*) and their topics, and topics not on record, cannot be left -> not_a_thread.
    service.stateStore.upsertThread({
      appId: APP_SCOUT,
      threadId: 'omt_dm_maya',
      rootMessageId: 'om_dm_root',
      chatId: 'oc_dm_maya',
      botId: 'bot-scout',
      direct: true
    })
    for (const place of ['oc_dm_maya', 'omt_dm_maya', 'omt_not_saved']) {
      const dmExtId = larkConversationExternalId(APP_SCOUT, place)
      writeLink(reopenedStore, scope, {
        source: 'lark',
        externalId: dmExtId,
        sessionId: 'sess-scout',
        agent: 'claude',
        paneKey: 'pane-scout-dm',
        bot: { kind: 'bot', botId: 'bot-scout' },
        createdAt: 2
      })
      await reopenedStore.flushPendingOrThrowAsync()
      await expect(
        CONNECTOR_LEAVE_THREAD_METHOD.handler(
          { sessionId: 'sess-scout' },
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test runtime with only leave-thread deps.
          {
            runtime: {
              bots: { enabled: () => true },
              lookAround: { botOfTidyUp: () => null, botOfLook: () => null },
              requireStore: () => reopenedStore,
              larkHost: service,
              getExternalConversationSeam: () => ({
                replyTarget: () => ({
                  key: { source: 'lark', externalId: dmExtId },
                  turnId: TURN_ID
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
      ).rejects.toMatchObject({ code: 'not_a_thread' })
    }
  })
})
