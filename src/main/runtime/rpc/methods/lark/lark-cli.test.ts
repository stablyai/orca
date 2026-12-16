// Real-HTTP and real-dispatcher integration & security-boundary tests for `lark.*` RPC methods.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../../shared/bot-types'
import { setSecretStore } from '../../../../../shared/secure-storage/secret-store'
import { chatPaneKey } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { agentSessionConversationView } from '../../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import type { AgentSessionRecord } from '../../../../../shared/agent-session/lifecycle/agent-session-record'
import type { LARK_CLI_METHOD_NAMES } from '../../../../../shared/rpc-contract/connectors/lark-cli-params'
import { lookAroundCommandAllowed } from '../../../../bots/bot-look-around-policy'
import { botToolRelay } from '../../../../bots/tool-relay/bot-tool-relay'
import { FakeLarkServer } from '../../../../lark/__tests__/fake-lark-server'
import { LARK_CARD_MAX_BYTES } from '../../../../lark/lark-cards'
import { LarkCredentialStore } from '../../../../lark/lark-credential-store'
import { LarkHostService } from '../../../../lark/lark-host-service'
import { LarkStateStore } from '../../../../lark/lark-state-store'
import {
  getStructuredAgentSessionHost,
  setStructuredAgentSessionHost
} from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { ReplyTarget } from '../../../../external-conversations/external-conversation-types'
import { OrchestrationDb } from '../../../orchestration/db/orchestration-db'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { RpcDispatcher } from '../../dispatcher'
import type { RpcRequest } from '../../core'
import { LARK_CLI_METHODS } from './lark-cli'

const APP_A = 'cli_a1b2c3d4e5f60001'
const APP_A2 = 'cli_a1b2c3d4e5f60002'
const APP_B = 'cli_a1b2c3d4e5f60003'
const SECRET_A = 'sec_never_leak_alpha_9999'
const SECRET_A2 = 'sec_never_leak_alpha2_8888'
const SECRET_B = 'sec_never_leak_beta_7777'
const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')

const SESSION_SCOUT = testOrcaSessionId('11111111-1111-4111-8111-111111111111')
const SESSION_OPS = testOrcaSessionId('22222222-2222-4222-8222-222222222222')
const SESSION_LOOK = testOrcaSessionId('33333333-3333-4333-8333-333333333333')
const SESSION_TIDY = testOrcaSessionId('44444444-4444-4444-8444-444444444444')
const SESSION_WORKER = testOrcaSessionId('55555555-5555-4555-8555-555555555555')

function makeBot(id: string, name: string, folderWorkspaceId: string): Bot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal Bot fixture for RPC tests.
  return {
    id,
    name,
    hostId: 'local',
    folder: id,
    folderWorkspaceId,
    agent: 'codex',
    avatar: null,
    paused: false,
    notifications: { needsInput: true, done: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    larkApps: [],
    chatSessionId: null,
    createdAt: 1_700_000_000_000
  } as unknown as Bot
}

function makeRecord(sessionId: string, workspaceId: string): AgentSessionRecord {
  const base = agentSessionRecordFixture(
    agentSessionLeaseFixture({ sessionId, runtimeKind: 'native' })
  )
  return { ...base, location: { ...base.location, workspaceId } }
}

describe('LARK_CLI_METHODS', () => {
  let tmpDir: string
  let server: FakeLarkServer
  let store: LarkCredentialStore
  let stateStore: LarkStateStore
  let host: LarkHostService
  let db: OrchestrationDb
  let runtime: OrcaRuntimeService
  let dispatcher: RpcDispatcher
  let bots: Bot[]
  let replyTargets: Map<string, ReplyTarget>
  let previousSecretStore: PropertyDescriptor | undefined
  let previousSessionHost: StructuredAgentSessionHost | null
  let reqSeq = 0

  async function dispatchLark<T>(
    method: (typeof LARK_CLI_METHOD_NAMES)[number],
    params: Record<string, unknown>,
    evidenceSessionId?: string
  ): Promise<{ ok: true; result: T } | { ok: false; code: string; message: string }> {
    const request: RpcRequest = {
      id: `req-${++reqSeq}`,
      authToken: 'test-token',
      method,
      params,
      ...(evidenceSessionId
        ? { orchestrationCompatibilityEvidence: { agentSessionId: evidenceSessionId } }
        : {})
    }
    const response = await dispatcher.dispatch(request)
    return response.ok
      ? {
          ok: true,
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test assertion narrows RPC success payload.
          result: response.result as T
        }
      : { ok: false, code: response.error.code, message: response.error.message }
  }

  beforeEach(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'orca-lark-cli-'))
    previousSecretStore = Object.getOwnPropertyDescriptor(globalThis, SECRET_STORE_SLOT)
    previousSessionHost = getStructuredAgentSessionHost()
    setSecretStore({
      isEncryptionAvailable: () => true,
      describeProtectionGap: () => null,
      encryptString: (plaintext) => Buffer.from(plaintext, 'utf-8'),
      decryptString: (ciphertext) => ciphertext.toString('utf-8')
    })

    server = new FakeLarkServer()
    await server.start()
    server.registerApp({
      appId: APP_A,
      appSecret: SECRET_A,
      botOpenId: 'ou_bot_scout',
      botName: 'Scout',
      chats: [
        { chatId: 'oc_group_alpha', name: 'Release Ops', members: [] },
        { chatId: 'oc_group_beta', name: 'Design Reviews', members: [] }
      ],
      messages: {
        oc_group_alpha: [
          {
            message_id: 'om_msg_099',
            chat_id: 'oc_group_alpha',
            msg_type: 'text',
            create_time: '1700000000000',
            sender: { id: 'ou_alice', sender_type: 'user' },
            body: { content: JSON.stringify({ text: 'Oldest message' }) }
          },
          {
            message_id: 'om_msg_100',
            chat_id: 'oc_group_alpha',
            msg_type: 'text',
            create_time: '1700000001000',
            sender: { id: 'ou_alice', sender_type: 'user' },
            body: { content: JSON.stringify({ text: 'Deploy build 42?' }) }
          },
          {
            message_id: 'om_msg_101',
            thread_id: 'omt_thread_100',
            root_id: 'om_msg_100',
            chat_id: 'oc_group_alpha',
            msg_type: 'interactive',
            create_time: '1700000002000',
            sender: { id: 'ou_bot_scout', sender_type: 'app' },
            body: {
              content: JSON.stringify({
                title: 'Report',
                elements: [
                  [
                    {
                      tag: 'a',
                      text: 'Deployment failed',
                      href: 'https://example.com/run/42'
                    }
                  ]
                ]
              })
            }
          }
        ],
        oc_dm_alice: [
          {
            message_id: 'om_dm_msg_1',
            chat_id: 'oc_dm_alice',
            msg_type: 'text',
            sender: { id: 'ou_alice', sender_type: 'user' },
            body: { content: JSON.stringify({ text: 'DM ping' }) }
          }
        ],
        omt_woke_1: [
          {
            message_id: 'om_woke_root',
            thread_id: 'omt_woke_1',
            chat_id: 'oc_group_alpha',
            msg_type: 'text',
            sender: { id: 'ou_alice', sender_type: 'user' },
            body: { content: JSON.stringify({ text: 'Thread opener' }) }
          },
          {
            message_id: 'om_woke_child',
            thread_id: 'omt_woke_1',
            root_id: 'om_woke_root',
            chat_id: 'oc_group_alpha',
            msg_type: 'text',
            sender: { id: 'ou_alice', sender_type: 'user' },
            body: { content: JSON.stringify({ text: 'Follow-up in thread' }) }
          }
        ],
        oc_group_beta: [
          {
            message_id: 'om_beta_1',
            chat_id: 'oc_group_beta',
            msg_type: 'text',
            sender: { id: 'ou_alice', sender_type: 'user' },
            body: { content: JSON.stringify({ text: 'Other group message' }) }
          }
        ],
        omt_thread_remote: [
          {
            message_id: 'om_remote_root',
            thread_id: 'omt_thread_remote',
            chat_id: 'oc_group_alpha',
            msg_type: 'text',
            sender: { id: 'ou_alice', sender_type: 'user' },
            body: { content: JSON.stringify({ text: 'Thread opener' }) }
          },
          {
            message_id: 'om_remote_child',
            thread_id: 'omt_thread_remote',
            root_id: 'om_remote_root',
            chat_id: 'oc_group_alpha',
            msg_type: 'text',
            sender: { id: 'ou_alice', sender_type: 'user' },
            body: { content: JSON.stringify({ text: 'Thread reply' }) }
          }
        ]
      }
    })
    server.registerApp({
      appId: APP_B,
      appSecret: SECRET_B,
      botOpenId: 'ou_bot_ops',
      botName: 'Ops',
      chats: [{ chatId: 'oc_ops_only', name: 'Ops Alerts', members: [] }]
    })

    bots = [makeBot('bot-scout', 'Scout', 'ws-scout'), makeBot('bot-ops', 'Ops', 'ws-ops')]
    replyTargets = new Map()
    const records = new Map<string, AgentSessionRecord>([
      [SESSION_SCOUT, makeRecord(SESSION_SCOUT, folderWorkspaceKey('ws-scout'))],
      [SESSION_OPS, makeRecord(SESSION_OPS, folderWorkspaceKey('ws-ops'))],
      [SESSION_LOOK, makeRecord(SESSION_LOOK, folderWorkspaceKey('ws-scout'))],
      [SESSION_TIDY, makeRecord(SESSION_TIDY, folderWorkspaceKey('ws-scout'))],
      [SESSION_WORKER, makeRecord(SESSION_WORKER, 'repo_1::/work/project')]
    ])
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: session store fixture for real resolveOrchestrationSessionCaller and botOfSession.
    setStructuredAgentSessionHost({
      deps: {
        store: {
          getRecord: (id: string) => records.get(id) ?? null,
          requireWritableRecord: (id: string) => {
            const rec = records.get(id)
            if (!rec) {
              throw new Error(`Missing test record ${id}`)
            }
            return rec
          },
          getConversation: (id: string) => {
            const rec = records.get(id)
            return rec ? agentSessionConversationView(rec) : null
          },
          listConversations: () => [...records.values()].map(agentSessionConversationView),
          listRecords: () => [...records.values()],
          connectorReplies: () => null
        }
      }
    } as unknown as StructuredAgentSessionHost)

    store = new LarkCredentialStore(join(tmpDir, 'lark-apps.enc'))
    stateStore = new LarkStateStore(join(tmpDir, 'lark-state.json'))
    await stateStore.load()
    stateStore.recordSeenPerson(APP_A, 'ou_alice', 'Alice', 1_700_000_000_000)

    host = new LarkHostService({
      userDataPath: tmpDir,
      credentialStore: store,
      stateStore,
      domainOverride: server.baseUrl,
      getBots: () => bots,
      seam: () => null,
      host: () => ({}),
      connectRetryBaseMs: 25
    })
    vi.spyOn(host.wsManager, 'connectApp').mockResolvedValue(true)

    const credA = await store.saveApp({
      appId: APP_A,
      appSecret: SECRET_A,
      region: 'feishu',
      botId: 'bot-scout',
      botName: 'Scout',
      botOpenId: 'ou_bot_scout'
    })
    const credB = await store.saveApp({
      appId: APP_B,
      appSecret: SECRET_B,
      region: 'feishu',
      botId: 'bot-ops',
      botName: 'Ops',
      botOpenId: 'ou_bot_ops'
    })
    await host.connectApp(credA)
    await host.connectApp(credB)

    db = new OrchestrationDb(':memory:')
    runtime = new OrcaRuntimeService()
    runtime.setOrchestrationDb(db)
    runtime.larkHost = host
    vi.spyOn(runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue()
    vi.spyOn(runtime.bots, 'enabled').mockReturnValue(true)
    vi.spyOn(runtime.bots, 'assertEnabled').mockImplementation(() => {})
    vi.spyOn(runtime.bots, 'list').mockImplementation(() => bots)
    vi.spyOn(runtime.lookAround, 'botOfLook').mockImplementation((id) =>
      id === SESSION_LOOK ? 'bot-scout' : null
    )
    vi.spyOn(runtime.lookAround, 'botOfTidyUp').mockImplementation((id) =>
      id === SESSION_TIDY ? 'bot-scout' : null
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal seam fixture exposing replyTarget.
    vi.spyOn(runtime, 'getExternalConversationSeam').mockReturnValue({
      replyTarget: (paneKey: string) => replyTargets.get(paneKey) ?? null
    } as ReturnType<OrcaRuntimeService['getExternalConversationSeam']>)
    dispatcher = new RpcDispatcher({ runtime, methods: LARK_CLI_METHODS })
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    host.stop()
    await stateStore.flush()
    await server.close()
    db.close()
    setStructuredAgentSessionHost(previousSessionHost)
    if (previousSecretStore) {
      Object.defineProperty(globalThis, SECRET_STORE_SLOT, previousSecretStore)
    } else {
      Reflect.deleteProperty(globalThis, SECRET_STORE_SLOT)
    }
    rmSync(tmpDir, { recursive: true, force: true })
  })

  it('binds all four Lark methods to host-verified session evidence and botToken through real RpcDispatcher', async () => {
    const listed = await dispatchLark<{ appId: string; chats: { chatId: string; name: string }[] }>(
      'lark.chats',
      { callerSessionId: SESSION_SCOUT },
      SESSION_SCOUT
    )
    expect(listed).toEqual({
      ok: true,
      result: {
        appId: APP_A,
        chats: [
          { chatId: 'oc_group_alpha', name: 'Release Ops' },
          { chatId: 'oc_group_beta', name: 'Design Reviews' }
        ],
        hasMore: false
      }
    })

    // Real dispatcher rejects every Lark method when bot A evidence carries bot B callerSessionId/botId.
    const forgedCases: [(typeof LARK_CLI_METHOD_NAMES)[number], Record<string, unknown>][] = [
      ['lark.chats', { callerSessionId: SESSION_OPS, botId: 'bot-ops' }],
      ['lark.read', { callerSessionId: SESSION_OPS, botId: 'bot-ops', target: 'oc_ops_only' }],
      [
        'lark.post',
        { callerSessionId: SESSION_OPS, botId: 'bot-ops', target: 'oc_ops_only', text: 'spoof' }
      ],
      [
        'lark.react',
        {
          callerSessionId: SESSION_OPS,
          botId: 'bot-ops',
          messageId: 'om_msg_100',
          emoji: 'THUMBSUP'
        }
      ]
    ]
    for (const [method, params] of forgedCases) {
      const denied = await dispatchLark(method, params, SESSION_SCOUT)
      expect(denied).toMatchObject({ ok: false, code: 'invalid_argument' })
    }

    // Raw callerSessionId without host-verified session evidence is refused.
    const unverified = await dispatchLark('lark.chats', { callerSessionId: SESSION_OPS })
    expect(unverified).toEqual({
      ok: false,
      code: 'invalid_argument',
      message: 'Caller session could not be verified.'
    })

    // Bot A's botToken blocks acting as bot B even from a non-home project workspace session.
    vi.spyOn(botToolRelay, 'botOf').mockImplementation((token) =>
      token === 'tok-scout' ? 'bot-scout' : null
    )
    const workerDenied = await dispatchLark(
      'lark.chats',
      { botToken: 'tok-scout', botId: 'bot-ops' },
      SESSION_WORKER
    )
    expect(workerDenied).toMatchObject({ ok: false, code: 'invalid_argument' })

    // Connecting a second app to the same bot forces explicit --app-id selection.
    server.registerApp({
      appId: APP_A2,
      appSecret: SECRET_A2,
      botOpenId: 'ou_bot_scout_2',
      botName: 'Scout International',
      chats: [{ chatId: 'oc_intl', name: 'Global', members: [] }]
    })
    const credA2 = await store.saveApp({
      appId: APP_A2,
      appSecret: SECRET_A2,
      region: 'lark',
      botId: 'bot-scout',
      botName: 'Scout International',
      botOpenId: 'ou_bot_scout_2'
    })
    await host.connectApp(credA2)

    const ambiguous = await dispatchLark('lark.chats', {}, SESSION_SCOUT)
    expect(ambiguous).toMatchObject({
      ok: false,
      code: 'invalid_argument',
      message: expect.stringContaining('--app-id')
    })

    const explicit = await dispatchLark<{ appId: string; chats: { chatId: string }[] }>(
      'lark.chats',
      { appId: APP_A2 },
      SESSION_SCOUT
    )
    expect(explicit).toEqual({
      ok: true,
      result: { appId: APP_A2, chats: [{ chatId: 'oc_intl', name: 'Global' }], hasMore: false }
    })
  })

  it('reads the latest page in chronological order, preserves received card hyperlinks, and rejects invalid targets', async () => {
    const read = await dispatchLark<{
      containerType: string
      hasMore: boolean
      messages: { messageId: string; senderName?: string; text: string }[]
    }>('lark.read', { target: 'oc_group_alpha', limit: 2 }, SESSION_SCOUT)

    expect(read.ok).toBe(true)
    if (!read.ok) {
      return
    }
    expect(read.result.containerType).toBe('chat')
    expect(read.result.hasMore).toBe(true)
    // Latest 2 of 3 messages (skipping om_msg_099), displayed oldest-to-newest.
    expect(read.result.messages).toHaveLength(2)
    expect(read.result.messages[0]).toMatchObject({
      messageId: 'om_msg_100',
      senderName: 'Alice',
      text: 'Deploy build 42?'
    })
    expect(read.result.messages[1]).toMatchObject({
      messageId: 'om_msg_101',
      text: 'Report\nDeployment failed (https://example.com/run/42)'
    })

    const badPrefix = await dispatchLark('lark.read', { target: 'om_msg_100' }, SESSION_SCOUT)
    expect(badPrefix).toMatchObject({ ok: false, code: 'invalid_argument' })
    const traversal = await dispatchLark('lark.read', { target: '../etc/passwd' }, SESSION_SCOUT)
    expect(traversal).toMatchObject({ ok: false, code: 'invalid_argument' })
  })

  it('posts cards, plain text, thread replies (root lookup ascending), and rolls back failed oversized uploads', async () => {
    const cardPost = await dispatchLark<{ messageId: string; format: string }>(
      'lark.post',
      { target: 'oc_group_alpha', text: '**Release ready**', postId: 'post-uuid-1' },
      SESSION_SCOUT
    )
    expect(cardPost).toMatchObject({ ok: true, result: { format: 'card' } })
    expect(server.ops[0]).toMatchObject({
      kind: 'send',
      targetId: 'oc_group_alpha',
      msgType: 'interactive',
      uuid: 'post-uuid-1'
    })

    const textReply = await dispatchLark<{ messageId: string; threadId?: string }>(
      'lark.post',
      {
        target: 'om_msg_100',
        text: '<at user_id="ou_alice">Alice</at> deployed.',
        inThread: true,
        format: 'text',
        postId: 'post-uuid-2'
      },
      SESSION_SCOUT
    )
    expect(textReply).toMatchObject({ ok: true, result: { threadId: 'omt_om_msg_100' } })
    expect(server.ops[1]).toMatchObject({
      kind: 'reply',
      targetId: 'om_msg_100',
      msgType: 'text',
      replyInThread: true,
      uuid: 'post-uuid-2'
    })

    // Thread id resolved via listMessages ascending fallback picks the earliest root message.
    const remoteThread = await dispatchLark(
      'lark.post',
      { target: 'omt_thread_remote', text: 'From API lookup' },
      SESSION_SCOUT
    )
    expect(remoteThread.ok).toBe(true)
    expect(server.ops[2]).toMatchObject({
      kind: 'reply',
      targetId: 'om_remote_root',
      replyInThread: true
    })

    // Oversized card uploads reply.md and sends summary card + file attachment.
    const bigText = 'A'.repeat(LARK_CARD_MAX_BYTES + 2_000)
    const oversized = await dispatchLark(
      'lark.post',
      { target: 'oc_group_alpha', text: bigText, postId: 'big-1' },
      SESSION_SCOUT
    )
    expect(oversized.ok).toBe(true)
    expect(server.uploads).toHaveLength(1)
    expect(server.uploads[0]?.fileName).toBe('reply.md')
    expect(server.ops.slice(-2)).toMatchObject([
      { kind: 'send', msgType: 'interactive', uuid: 'big-1:card' },
      { kind: 'send', msgType: 'file', uuid: 'big-1:file' }
    ])

    // If the file send fails after summary card succeeds, the orphaned summary card is deleted.
    server.registerApp({
      appId: APP_A,
      appSecret: SECRET_A,
      botOpenId: 'ou_bot_scout',
      botName: 'Scout',
      sendErrors: [{ msgType: 'file', httpStatus: 500, code: 500000, msg: 'file send failed' }]
    })
    const rollback = await dispatchLark(
      'lark.post',
      { target: 'oc_group_alpha', text: bigText, postId: 'big-fail' },
      SESSION_SCOUT
    )
    expect(rollback.ok).toBe(false)
    expect(server.ops.at(-1)).toMatchObject({ kind: 'delete' })

    const badThread = await dispatchLark(
      'lark.post',
      { target: 'oc_group_alpha', text: 'hi', inThread: true },
      SESSION_SCOUT
    )
    expect(badThread).toMatchObject({
      ok: false,
      code: 'invalid_argument',
      message: expect.stringContaining('--in-thread')
    })
  })

  it('enforces look-around, tidy-up, resolved waking-conversation refusal (DM & non-root thread), and secret-free errors', async () => {
    expect(lookAroundCommandAllowed('orca lark chats')).toBe(true)
    expect(lookAroundCommandAllowed('orca lark read oc_group_alpha')).toBe(true)
    expect(lookAroundCommandAllowed("orca lark post oc_group_alpha 'hi'")).toBe(false)
    expect(lookAroundCommandAllowed('orca lark react om_msg_100 THUMBSUP')).toBe(false)

    expect(await dispatchLark('lark.chats', {}, SESSION_LOOK)).toMatchObject({
      ok: true,
      result: { appId: APP_A }
    })
    expect(
      await dispatchLark('lark.post', { target: 'oc_group_alpha', text: 'nope' }, SESSION_LOOK)
    ).toMatchObject({
      ok: false,
      message: expect.stringContaining('Looking around can only read')
    })
    expect(
      await dispatchLark('lark.react', { messageId: 'om_msg_100', emoji: 'THUMBSUP' }, SESSION_LOOK)
    ).toMatchObject({
      ok: false,
      message: expect.stringContaining('Looking around can only read')
    })
    expect(await dispatchLark('lark.chats', {}, SESSION_TIDY)).toMatchObject({
      ok: false,
      message: expect.stringContaining('tidy-up only replies')
    })

    // Thread wake refuses the thread id, root message id, AND non-root child message id inside that thread.
    stateStore.upsertThread({
      appId: APP_A,
      threadId: 'omt_woke_1',
      rootMessageId: 'om_woke_root',
      chatId: 'oc_group_alpha',
      botId: 'bot-scout'
    })
    replyTargets.set(chatPaneKey(SESSION_SCOUT), {
      key: { source: 'lark', externalId: `${APP_A}:omt_woke_1` },
      worktreeId: 'ws-scout',
      place: 'Feishu group',
      turnId: 1
    })
    for (const sameTarget of ['omt_woke_1', 'om_woke_root', 'om_woke_child']) {
      expect(
        await dispatchLark('lark.post', { target: sameTarget, text: 'dup' }, SESSION_SCOUT)
      ).toMatchObject({ ok: false, message: expect.stringContaining('orca bot reply') })
    }
    // Posting to a message in another group still works.
    expect(
      await dispatchLark('lark.post', { target: 'om_beta_1', text: 'cross-chat' }, SESSION_SCOUT)
    ).toMatchObject({ ok: true })

    // DM wake refuses replying to an om_... message belonging to that DM chat.
    replyTargets.set(chatPaneKey(SESSION_SCOUT), {
      key: { source: 'lark', externalId: `${APP_A}:oc_dm_alice` },
      worktreeId: 'ws-scout',
      place: 'Feishu DM',
      turnId: 2
    })
    expect(
      await dispatchLark('lark.post', { target: 'om_dm_msg_1', text: 'dup dm' }, SESSION_SCOUT)
    ).toMatchObject({ ok: false, message: expect.stringContaining('orca bot reply') })
    expect(
      await dispatchLark('lark.post', { target: 'om_beta_1', text: 'other chat' }, SESSION_SCOUT)
    ).toMatchObject({ ok: true })

    // Reactions succeed and errors never leak appSecret or tenant tokens.
    expect(
      await dispatchLark(
        'lark.react',
        { messageId: 'om_msg_100', emoji: 'THUMBSUP' },
        SESSION_SCOUT
      )
    ).toMatchObject({ ok: true, result: { reactionId: 'rx_1', emoji: 'THUMBSUP' } })

    const badEmoji = await dispatchLark(
      'lark.react',
      { messageId: 'om_msg_100', emoji: 'NOT_A_REAL_EMOJI' },
      SESSION_SCOUT
    )
    expect(badEmoji.ok).toBe(false)
    if (!badEmoji.ok) {
      expect(badEmoji.message).toContain('emoji type')
      expect(badEmoji.message).not.toContain(SECRET_A)
      expect(badEmoji.message).not.toContain('tok_')
    }
  })
})
