// Real-HTTP integration and security-boundary tests for `lark.chats|read|post|react` RPC methods.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../../shared/bot-types'
import { setSecretStore } from '../../../../../shared/secure-storage/secret-store'
import { chatPaneKey } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { lookAroundCommandAllowed } from '../../../../bots/bot-look-around-policy'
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
import type { RpcContext } from '../../core'
import { LARK_CLI_METHODS } from './lark-cli'

const APP_A = 'cli_a1b2c3d4e5f60001'
const APP_A2 = 'cli_a1b2c3d4e5f60002'
const APP_B = 'cli_a1b2c3d4e5f60003'
const SECRET_A = 'sec_never_leak_alpha_9999'
const SECRET_A2 = 'sec_never_leak_alpha2_8888'
const SECRET_B = 'sec_never_leak_beta_7777'
const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')

const SESSION_SCOUT = 'sess-scout-home'
const SESSION_OPS = 'sess-ops-home'
const SESSION_LOOK = 'sess-scout-look'
const SESSION_TIDY = 'sess-scout-tidy'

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

async function callLarkMethod<T>(name: string, params: unknown, ctx: RpcContext): Promise<T> {
  const method = LARK_CLI_METHODS.find((entry) => entry.name === name)
  if (!method) {
    throw new Error(`Missing method ${name}`)
  }
  const parsed = method.params ? method.params.parse(params) : params
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: validated against method.params above.
  return (method.handler as (input: unknown, context: RpcContext) => Promise<T>)(parsed, ctx)
}

describe('LARK_CLI_METHODS', () => {
  let tmpDir: string
  let server: FakeLarkServer
  let store: LarkCredentialStore
  let stateStore: LarkStateStore
  let host: LarkHostService
  let bots: Bot[]
  let replyTargets: Map<string, ReplyTarget>
  let previousSecretStore: PropertyDescriptor | undefined
  let previousSessionHost: StructuredAgentSessionHost | null

  function makeContext(overrides: Partial<RpcContext> = {}): RpcContext {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal RpcContext covering bots, larkHost, lookAround, and seam.
    return {
      runtime: {
        larkHost: host,
        larkHostLifecycle: null,
        bots: {
          enabled: () => true,
          assertEnabled: () => {},
          list: () => bots
        },
        lookAround: {
          botOfLook: (sessionId: string) => (sessionId === SESSION_LOOK ? 'bot-scout' : null),
          botOfTidyUp: (sessionId: string) => (sessionId === SESSION_TIDY ? 'bot-scout' : null)
        },
        getExternalConversationSeam: () => ({
          replyTarget: (paneKey: string) => replyTargets.get(paneKey) ?? null
        })
      },
      ...overrides
    } as unknown as RpcContext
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
                raw_card_content: JSON.stringify({
                  schema: '2.0',
                  body: { elements: [{ tag: 'markdown', content: 'Build 42 is green.' }] }
                })
              })
            }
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
    const workspaces = new Map<string, string>([
      [SESSION_SCOUT, folderWorkspaceKey('ws-scout')],
      [SESSION_OPS, folderWorkspaceKey('ws-ops')]
    ])
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal conversation lookup for real botOfSession.
    setStructuredAgentSessionHost({
      deps: {
        store: {
          getConversation: (id: string) => {
            const workspaceId = workspaces.get(id)
            return workspaceId ? { location: { workspaceId } } : undefined
          },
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
  })

  afterEach(async () => {
    host.stop()
    await stateStore.flush()
    await server.close()
    setStructuredAgentSessionHost(previousSessionHost)
    if (previousSecretStore) {
      Object.defineProperty(globalThis, SECRET_STORE_SLOT, previousSecretStore)
    } else {
      Reflect.deleteProperty(globalThis, SECRET_STORE_SLOT)
    }
    rmSync(tmpDir, { recursive: true, force: true })
  })

  it('lists chats for the calling bot, blocks cross-bot impersonation, and disambiguates multiple apps', async () => {
    const ctx = makeContext()
    const listed = await callLarkMethod<{
      appId: string
      chats: { chatId: string; name: string }[]
    }>('lark.chats', { callerSessionId: SESSION_SCOUT }, ctx)
    expect(listed.appId).toBe(APP_A)
    expect(listed.chats).toEqual([
      { chatId: 'oc_group_alpha', name: 'Release Ops' },
      { chatId: 'oc_group_beta', name: 'Design Reviews' }
    ])

    await expect(
      callLarkMethod('lark.chats', { callerSessionId: SESSION_SCOUT, botId: 'bot-ops' }, ctx)
    ).rejects.toThrow('own Feishu / Lark app')

    // Verified orchestrationCaller overrides a spoofed callerSessionId.
    const spoofedCtx = makeContext({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal OrchestrationSessionCaller fixture for caller verification.
      orchestrationCaller: {
        sessionId: SESSION_SCOUT,
        orcaSessionId: SESSION_SCOUT,
        workspaceId: 'ws-scout'
      } as RpcContext['orchestrationCaller']
    })
    await expect(
      callLarkMethod('lark.chats', { callerSessionId: SESSION_OPS, botId: 'bot-ops' }, spoofedCtx)
    ).rejects.toThrow('own Feishu / Lark app')

    // Connecting a second app to the same bot forces explicit --app selection.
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

    await expect(
      callLarkMethod('lark.chats', { callerSessionId: SESSION_SCOUT }, ctx)
    ).rejects.toThrow('multiple Feishu / Lark apps')

    const explicit = await callLarkMethod<{ appId: string; chats: { chatId: string }[] }>(
      'lark.chats',
      { callerSessionId: SESSION_SCOUT, appId: APP_A2 },
      ctx
    )
    expect(explicit.appId).toBe(APP_A2)
    expect(explicit.chats).toEqual([{ chatId: 'oc_intl', name: 'Global' }])
  })

  it('reads chat messages including Card 2.0 payloads and rejects invalid target ids', async () => {
    const ctx = makeContext()
    const read = await callLarkMethod<{
      containerType: string
      messages: { messageId: string; senderName?: string; text: string }[]
    }>('lark.read', { callerSessionId: SESSION_SCOUT, target: 'oc_group_alpha', limit: 10 }, ctx)

    expect(read.containerType).toBe('chat')
    expect(read.messages).toHaveLength(2)
    expect(read.messages[0]).toMatchObject({
      messageId: 'om_msg_100',
      senderName: 'Alice',
      text: 'Deploy build 42?'
    })
    expect(read.messages[1]).toMatchObject({
      messageId: 'om_msg_101',
      text: 'Build 42 is green.'
    })

    await expect(
      callLarkMethod('lark.read', { callerSessionId: SESSION_SCOUT, target: 'om_msg_100' }, ctx)
    ).rejects.toThrow()
    await expect(
      callLarkMethod('lark.read', { callerSessionId: SESSION_SCOUT, target: '../etc/passwd' }, ctx)
    ).rejects.toThrow()
  })

  it('posts cards, plain text, oversized reply.md uploads, message replies, and thread replies', async () => {
    const ctx = makeContext()

    const cardPost = await callLarkMethod<{ messageId: string; format: string }>(
      'lark.post',
      {
        callerSessionId: SESSION_SCOUT,
        target: 'oc_group_alpha',
        text: '**Release ready**',
        postId: 'post-uuid-1'
      },
      ctx
    )
    expect(cardPost.format).toBe('card')
    expect(server.ops[0]).toMatchObject({
      kind: 'send',
      targetId: 'oc_group_alpha',
      msgType: 'interactive',
      uuid: 'post-uuid-1'
    })

    const textReply = await callLarkMethod<{ messageId: string; threadId?: string }>(
      'lark.post',
      {
        callerSessionId: SESSION_SCOUT,
        target: 'om_msg_100',
        text: '<at user_id="ou_alice">Alice</at> deployed.',
        inThread: true,
        format: 'text',
        postId: 'post-uuid-2'
      },
      ctx
    )
    expect(textReply.threadId).toBe('omt_om_msg_100')
    expect(server.ops[1]).toMatchObject({
      kind: 'reply',
      targetId: 'om_msg_100',
      msgType: 'text',
      replyInThread: true,
      uuid: 'post-uuid-2'
    })

    // Thread id resolved from local stateStore.
    stateStore.upsertThread({
      appId: APP_A,
      threadId: 'omt_local_1',
      rootMessageId: 'om_local_root',
      chatId: 'oc_group_alpha',
      botId: 'bot-scout'
    })
    await callLarkMethod(
      'lark.post',
      { callerSessionId: SESSION_SCOUT, target: 'omt_local_1', text: 'From state store' },
      ctx
    )
    expect(server.ops[2]).toMatchObject({
      kind: 'reply',
      targetId: 'om_local_root',
      replyInThread: true
    })

    // Thread id resolved via listMessages fallback when absent from local stateStore.
    await callLarkMethod(
      'lark.post',
      { callerSessionId: SESSION_SCOUT, target: 'omt_thread_remote', text: 'From API lookup' },
      ctx
    )
    expect(server.ops[3]).toMatchObject({
      kind: 'reply',
      targetId: 'om_remote_root',
      replyInThread: true
    })

    // Oversized card falls back to uploading reply.md + sending summary card and file attachment.
    const bigText = 'A'.repeat(LARK_CARD_MAX_BYTES + 2_000)
    await callLarkMethod(
      'lark.post',
      { callerSessionId: SESSION_SCOUT, target: 'oc_group_alpha', text: bigText, postId: 'big-1' },
      ctx
    )
    expect(server.uploads).toHaveLength(1)
    expect(server.uploads[0]?.fileName).toBe('reply.md')
    expect(server.ops.slice(-2)).toMatchObject([
      { kind: 'send', msgType: 'interactive', uuid: 'big-1:card' },
      { kind: 'send', msgType: 'file', uuid: 'big-1:file' }
    ])

    await expect(
      callLarkMethod(
        'lark.post',
        { callerSessionId: SESSION_SCOUT, target: 'oc_group_alpha', text: 'hi', inThread: true },
        ctx
      )
    ).rejects.toThrow('--in-thread')
  })

  it('enforces look-around, tidy-up, waking-conversation refusal, and secret-free API errors', async () => {
    const ctx = makeContext()

    // Look-around allows reads and refuses writes, in both RPC and shell policy.
    expect(lookAroundCommandAllowed('orca lark chats')).toBe(true)
    expect(lookAroundCommandAllowed('orca lark read oc_group_alpha')).toBe(true)
    expect(lookAroundCommandAllowed("orca lark post oc_group_alpha 'hi'")).toBe(false)
    expect(lookAroundCommandAllowed('orca lark react om_msg_100 THUMBSUP')).toBe(false)

    await expect(
      callLarkMethod('lark.chats', { callerSessionId: SESSION_LOOK }, ctx)
    ).resolves.toMatchObject({ appId: APP_A })
    await expect(
      callLarkMethod(
        'lark.post',
        { callerSessionId: SESSION_LOOK, target: 'oc_group_alpha', text: 'nope' },
        ctx
      )
    ).rejects.toThrow('Looking around can only read')
    await expect(
      callLarkMethod(
        'lark.react',
        { callerSessionId: SESSION_LOOK, messageId: 'om_msg_100', emoji: 'THUMBSUP' },
        ctx
      )
    ).rejects.toThrow('Looking around can only read')

    // Tidy-up refuses every call.
    await expect(
      callLarkMethod('lark.chats', { callerSessionId: SESSION_TIDY }, ctx)
    ).rejects.toThrow('tidy-up only replies')

    // Waking-conversation guard blocks posting into the exact Feishu thread/root that woke this run.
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
    await expect(
      callLarkMethod(
        'lark.post',
        { callerSessionId: SESSION_SCOUT, target: 'omt_woke_1', text: 'duplicate' },
        ctx
      )
    ).rejects.toThrow('orca bot reply')
    await expect(
      callLarkMethod(
        'lark.post',
        { callerSessionId: SESSION_SCOUT, target: 'om_woke_root', text: 'duplicate root' },
        ctx
      )
    ).rejects.toThrow('orca bot reply')
    // Posting into a different chat still works.
    await expect(
      callLarkMethod(
        'lark.post',
        { callerSessionId: SESSION_SCOUT, target: 'oc_group_beta', text: 'cross-chat update' },
        ctx
      )
    ).resolves.toMatchObject({ appId: APP_A })

    // Reactions succeed and error messages never leak credentials.
    const reacted = await callLarkMethod<{ reactionId: string; emoji: string }>(
      'lark.react',
      { callerSessionId: SESSION_SCOUT, messageId: 'om_msg_100', emoji: 'THUMBSUP' },
      ctx
    )
    expect(reacted).toMatchObject({ reactionId: 'rx_1', emoji: 'THUMBSUP' })

    const err = await callLarkMethod(
      'lark.react',
      { callerSessionId: SESSION_SCOUT, messageId: 'om_msg_100', emoji: 'NOT_A_REAL_EMOJI' },
      ctx
    ).catch((caught: unknown) => caught)
    expect(err).toBeInstanceOf(Error)
    const errMessage = err instanceof Error ? err.message : ''
    expect(errMessage).toContain('emoji type')
    expect(errMessage).not.toContain(SECRET_A)
    expect(errMessage).not.toContain('tok_')
  })
})
