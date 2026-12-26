// Regression tests for continuing a native Bot chat in Feishu / Lark owner DM topics:
// data integrity (Step 2 rollback, idempotent already_linked, group-link preservation),
// end-to-end DM thread reuse + desktop mirroring + worker report promotion, and multi-app appId validation.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OrcaSessionId } from '../../shared/agent-session/identity/orca-session-address'
import type { Bot } from '../../shared/bot-types'
import { isLarkOwnerDmMirrorLink } from '../../shared/connectors/conversation-mirror-presentation'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { makeTestBot } from '../../shared/bots/core/bot.test-fixture'
import type { ConversationChatHost } from '../external-conversations/external-conversation-chat'
import { chatPaneKey } from '../external-conversations/external-conversation-chat'
import { DeliveryReceipts } from '../external-conversations/external-conversation-delivery-receipts'
import {
  findLinkForSession,
  findLinksForSession,
  writeLink,
  type ExternalConversationLinkStore
} from '../external-conversations/external-conversation-links'
import { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { SlackMirror } from '../external-conversations/slack-mirror'
import { FakeLarkServer } from '../lark/__tests__/fake-lark-server'
import { larkContinueInConnectorAdapter } from '../lark/lark-continue-in-connector'
import { LarkCredentialStore } from '../lark/lark-credential-store'
import { LarkHostService } from '../lark/lark-host-service'
import { createLarkConversationMirror } from '../lark/lark-mirror'
import { LarkStateStore } from '../lark/lark-state-store'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import {
  agentMessageLineage,
  reportsToConversation
} from '../runtime/orchestration/mailbox/senders/agent-message-relation'
import {
  continueNativeChatInConnector,
  registerContinueInConnectorAdapter
} from './continue-in-connector'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: valid UUID v4 literals for test OrcaSessionIds.
const NATIVE_SESSION_ID = '11111111-1111-4111-8111-111111111111' as OrcaSessionId
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: valid UUID v4 literals for test OrcaSessionIds.
const SECOND_SESSION_ID = '55555555-5555-4555-8555-555555555555' as OrcaSessionId
const FEISHU_APP_ID = 'cli_a1b2c3d4e5f60001'
const LARK_INTL_APP_ID = 'cli_a1b2c3d4e5f60002'
const OTHER_BOT_APP_ID = 'cli_a1b2c3d4e5f60003'
const UNPAIRED_APP_ID = 'cli_a1b2c3d4e5f60004'
const UNKNOWN_APP_ID = 'cli_deadbeef00000000'
const OWNER_OPEN_ID = 'ou_owner_continue_01'
const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')

function makeMemoryLinkStore(folderId: string): ExternalConversationLinkStore & {
  links: ExternalConversationLink[]
} {
  const folder: {
    id: string
    name: string
    path: string
    externalConversations: ExternalConversationLink[]
  } = {
    id: folderId,
    name: 'bot-home',
    path: '/tmp/bot-home',
    externalConversations: []
  }
  const store = {
    get links() {
      return folder.externalConversations
    },
    getRepos: () => [],
    getAllWorktreeMeta: () => ({}),
    getWorktreeMeta: () => undefined,
    getFolderWorkspace: (id: string) => (id === folder.id ? folder : undefined),
    getFolderWorkspaces: () => [folder],
    getWorktrees: () => [],
    updateFolderWorkspace: (
      _id: string,
      patch: { externalConversations?: ExternalConversationLink[] }
    ) => {
      if (patch.externalConversations !== undefined) {
        folder.externalConversations = [...patch.externalConversations]
      }
    },
    updateWorktree: () => {},
    setWorktreeMeta: () => {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: in-memory test store implementing workspace record methods used by external-conversation-links.
  return store as unknown as ExternalConversationLinkStore & { links: ExternalConversationLink[] }
}

function makeFakeChatHost(
  admittedSends: { sessionId: string; text: string }[],
  validSessionIds: readonly string[] = [NATIVE_SESSION_ID]
): {
  chatHost: ConversationChatHost
  emitTurnEnded: (sessionId: string, reply: string, at?: number) => void
} {
  type CompletionSub = { emit: (event: unknown) => void }
  const validSet = new Set(validSessionIds)
  const subscribers = new Set<CompletionSub>()
  const repliesByTurn = new Map<string, string>()
  let turnSeq = 0
  const chat = {
    deps: {
      store: {
        getConversation: (sessionId: string) =>
          validSet.has(sessionId)
            ? {
                sessionId,
                provider: 'claude',
                runtimeFence: 1,
                location: { workspaceId: 'folder:test' }
              }
            : null
      }
    },
    conversation: async (sessionId: string) =>
      validSet.has(sessionId)
        ? { sessionId, items: [], submissions: [], queuedMessages: [] }
        : null,
    send: async (
      _caller: unknown,
      mutation: {
        sessionId?: string
        target?: { sessionId?: string }
        body?: { blocks?: { type?: string; text?: string }[] }
        admitted?: () => void
      }
    ) => {
      const targetSessionId =
        mutation.sessionId ?? mutation.target?.sessionId ?? validSessionIds[0] ?? NATIVE_SESSION_ID
      const text = mutation.body?.blocks?.map((b) => b.text ?? '').join('\n') ?? ''
      admittedSends.push({ sessionId: targetSessionId, text })
      mutation.admitted?.()
      return {
        ok: true as const,
        receipt: {
          kind: 'accepted' as const,
          sessionId: targetSessionId,
          clientMessageId: `cm_${admittedSends.length}`
        }
      }
    },
    waitForSendSettlement: async () => ({ kind: 'accepted' as const }),
    subscribeTurnCompletions: (sub: CompletionSub) => {
      subscribers.add(sub)
      return () => subscribers.delete(sub)
    },
    publishedWork: () => null,
    journalReads: async () => ({
      operationWindow: async (anchors: { turnIds?: readonly string[] }) => {
        const turnId = anchors.turnIds?.[0] ?? 'turn_1'
        const reply = repliesByTurn.get(turnId) ?? ''
        return {
          snapshot: {
            cursor: { epoch: 1, sequence: 2 },
            submissions: [],
            items: [
              {
                itemId: `turn-row:${turnId}`,
                sequence: 1,
                body: {
                  kind: 'status',
                  turnLifecycle: { turnId, startedAt: 50_000, outcome: 'success' }
                }
              },
              {
                itemId: `msg:${turnId}`,
                sequence: 2,
                turnScope: { kind: 'turn', turnItemId: `turn-row:${turnId}` },
                body: {
                  kind: 'message',
                  role: 'assistant',
                  blocks: [{ type: 'text', text: reply }]
                }
              }
            ]
          }
        }
      },
      canonicalItemIds: async () => new Map(),
      requestFailure: async () => ({
        items: [],
        submissions: [],
        cursor: { epoch: 1, sequence: 0 }
      })
    })
  }
  const chatHost = {
    current: () => chat,
    ensure: async () => chat,
    onChanged: () => () => {}
  }
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal fake ConversationChatHost exercising real Seam & ChatDeliveries paths.
    chatHost: chatHost as unknown as ConversationChatHost,
    emitTurnEnded: (sessionId: string, reply: string, at = 102_000) => {
      const turnId = `turn_${++turnSeq}`
      repliesByTurn.set(turnId, reply)
      for (const sub of subscribers) {
        sub.emit({
          type: 'completion',
          completion: {
            sessionId,
            turnId,
            outcome: 'success',
            completedAt: at,
            journalCursor: { epoch: 1, sequence: 2 }
          }
        })
      }
    }
  }
}

function makeFakeConversationHost(
  botId: string,
  folderWorkspaceId: string,
  chatHost: ConversationChatHost
) {
  const host = {
    chat: chatHost,
    bots: {
      refusal: (id: string) => (id === botId ? null : 'bot_not_found'),
      open: async () => {
        throw new Error('must reuse existing native sessionId, never start a new chat')
      },
      workLinks: async () => []
    },
    worktreeOf: () => folderWorkspaceKey(folderWorkspaceId)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host stub implementing chat/bots/worktreeOf for ExternalConversationSeam.
  return host as never
}

describe('continueNativeChatInConnector (Feishu / Lark DM)', () => {
  let tempDir: string
  let db: OrchestrationDb
  let receipts: DeliveryReceipts
  let unregisterLark: (() => void) | undefined
  let larkServer: FakeLarkServer | null = null
  let larkHost: LarkHostService | null = null

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'orca-continue-im-'))
    db = new OrchestrationDb(':memory:')
    receipts = new DeliveryReceipts(
      () => db,
      () => null
    )
    unregisterLark = registerContinueInConnectorAdapter(larkContinueInConnectorAdapter)
    setSecretStore({
      isEncryptionAvailable: () => true,
      describeProtectionGap: () => null,
      encryptString: (plaintext) => Buffer.from(plaintext, 'utf-8'),
      decryptString: (ciphertext) => ciphertext.toString('utf-8')
    })
  })

  afterEach(async () => {
    larkHost?.stop()
    larkHost = null
    await larkServer?.close()
    larkServer = null
    unregisterLark?.()
    db.close()
    Reflect.deleteProperty(globalThis, SECRET_STORE_SLOT)
    rmSync(tempDir, { recursive: true, force: true })
  })

  it('completes Feishu/Lark DM loopback: anchor card + topic reply + same-session reuse + desktop mirror + worker promotion + idempotent already_linked', async () => {
    larkServer = new FakeLarkServer()
    larkServer.registerApp({
      appId: FEISHU_APP_ID,
      appSecret: 'lark-secret',
      botOpenId: 'ou_bot_lark_1',
      botName: 'Atlas'
    })
    await larkServer.start()

    const bot: Bot = makeTestBot({
      id: 'bot_lark_1',
      name: 'Atlas',
      folderWorkspaceId: 'folder_lark_1',
      larkApps: [{ appId: FEISHU_APP_ID, region: 'feishu', botName: 'Atlas' }]
    })
    const store = makeMemoryLinkStore(bot.folderWorkspaceId)
    const sentToChat: { sessionId: string; text: string }[] = []
    const { chatHost, emitTurnEnded } = makeFakeChatHost(sentToChat)
    const abort = new AbortController()
    let mirror: SlackMirror | null = null

    const seam = new ExternalConversationSeam({
      store,
      receipts,
      slackMirror: () => mirror,
      onWorkspaceRemoved: () => () => {},
      readHookRow: () => null,
      onAgentPaneChange: () => () => {},
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test chat host stub returned by chatHost.current().
      chatHost: () => chatHost.current() as never
    })

    const credentialStore = new LarkCredentialStore(join(tempDir, 'lark-creds.json'))
    await credentialStore.saveApp({
      appId: FEISHU_APP_ID,
      appSecret: 'lark-secret',
      region: 'feishu',
      botId: bot.id,
      botName: bot.name,
      botOpenId: 'ou_bot_lark_1',
      ownerOpenId: OWNER_OPEN_ID
    })
    const stateStore = new LarkStateStore(':memory:')
    stateStore.recordSeenPerson(FEISHU_APP_ID, OWNER_OPEN_ID, 'Alex', 99_000, 'oc_lark_owner_dm')

    larkHost = new LarkHostService({
      userDataPath: tempDir,
      credentialStore,
      stateStore,
      domainOverride: larkServer.baseUrl,
      isEnabled: () => true,
      getBots: () => [bot],
      seam: () => seam,
      host: () => makeFakeConversationHost(bot.id, bot.folderWorkspaceId, chatHost)
    })
    await larkHost.connectApp((await credentialStore.listApps())[0]!)
    vi.spyOn(larkHost.wsManager, 'getConnectionState').mockReturnValue('connected')

    const larkMirror = createLarkConversationMirror(larkHost)
    mirror = new SlackMirror({
      accepts: isLarkOwnerDmMirrorLink,
      transport: () => larkMirror,
      store,
      cloud: () => null,
      orcaName: () => 'Alex',
      botSetting: () => true,
      readMessage: async () => null,
      emitTurnEnd: (event) => seam.tellTurnEnd(event),
      signal: abort.signal
    })

    const run = db.runs.createRun({
      objective: 'Native session background work',
      coordinatorHandle: null,
      coordinatorPaneKey: chatPaneKey(NATIVE_SESSION_ID),
      coordinatorOrcaSessionId: NATIVE_SESSION_ID
    })
    const task = db.tasks.createTask({ runId: run.id, spec: 'Background analysis' })
    const dispatch = db.dispatches.createDispatchContext({
      taskId: task.id,
      assigneeHandle: 'worker-pane-1',
      creator: { kind: 'session', orcaSessionId: NATIVE_SESSION_ID },
      maxDepth: 2
    })
    expect(dispatch.creator_turn_source).toBeNull()

    const result = await continueNativeChatInConnector(
      { store, getSeam: () => seam, larkHost, getOrchestrationDb: () => db },
      {
        bot,
        sessionId: NATIVE_SESSION_ID,
        agent: 'claude',
        channel: 'lark',
        record: {
          conversationName: 'Canary rollout checklist',
          lastTurn: {
            state: 'settled',
            at: 100_000,
            prompt: 'List canary rollout risks',
            reply: 'Checked 3 risks: config drift, rollback script, and alert thresholds.'
          }
        }
      }
    )

    expect(result.status).toBe('continued')
    if (result.status !== 'continued') {
      throw new Error('expected continued')
    }
    expect(result.channel).toBe('lark')
    expect(result.appId).toBe(FEISHU_APP_ID)

    const sendOps = larkServer.ops.filter((op) => op.kind === 'send')
    const replyOps = larkServer.ops.filter((op) => op.kind === 'reply')
    expect(sendOps).toHaveLength(1)
    expect(sendOps[0]!.receiveIdType).toBe('open_id')
    expect(sendOps[0]!.targetId).toBe(OWNER_OPEN_ID)
    expect(replyOps).toHaveLength(1)
    expect(replyOps[0]!.targetId).toBe(result.rootMessageId)
    expect(replyOps[0]!.replyInThread).toBe(true)

    expect(findLinkForSession(store, NATIVE_SESSION_ID)?.link).toMatchObject({
      source: 'lark',
      sessionId: NATIVE_SESSION_ID,
      bot: { kind: 'bot', botId: bot.id },
      opener: { role: 'owner', name: 'Alex', dm: true },
      mirror: true,
      mirrorChosen: true
    })

    expect(db.dispatches.getDispatchContextById(dispatch.id)?.creator_turn_source).toBe('connector')
    const lineage = agentMessageLineage({
      db,
      sender: { address: `dispatch:${dispatch.id}`, terminalHandle: null, orcaSessionId: null },
      recipient: `run:${run.id}`,
      runId: run.id,
      recipientDispatchId: null,
      messageType: 'worker_done'
    })
    expect(reportsToConversation(lineage)).toBe(true)

    await larkHost.router.handleMessage({
      appId: FEISHU_APP_ID,
      messageId: 'om_lark_owner_reply_1',
      chatId: 'oc_lark_owner_dm',
      chatType: 'p2p',
      threadId: result.threadId,
      rootId: result.rootMessageId,
      senderOpenId: OWNER_OPEN_ID,
      senderType: 'user',
      msgType: 'text',
      content: JSON.stringify({ text: 'Add rollback verification too' }),
      mentions: []
    })
    expect(sentToChat).toHaveLength(1)
    expect(sentToChat[0]!.sessionId).toBe(NATIVE_SESSION_ID)
    expect(sentToChat[0]!.text).toContain('Add rollback verification too')

    const repliesBeforeMirror = larkServer.ops.filter((op) => op.kind === 'reply').length
    seam.messageAdmitted(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal desktop user message payload for SlackMirror.admitted test.
      {
        workspaceId: folderWorkspaceKey(bot.folderWorkspaceId),
        sessionId: NATIVE_SESSION_ID,
        clientMessageId: 'desktop-lark-msg-1',
        body: {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'text', text: 'Schedule rollback drill for 8pm' }]
        }
      } as never
    )
    await vi.waitFor(() => {
      const replies = larkServer!.ops.filter((op) => op.kind === 'reply')
      expect(replies.length).toBeGreaterThan(repliesBeforeMirror)
      expect(
        replies.some((m) => String(m.content ?? '').includes('Schedule rollback drill for 8pm'))
      ).toBe(true)
    })

    const repliesBeforeTurnEnd = larkServer.ops.filter((op) => op.kind === 'reply').length
    emitTurnEnded(NATIVE_SESSION_ID, 'Added the 8pm rollback drill to the checklist.', 102_000)
    await vi.waitFor(() => {
      const replies = larkServer!.ops.filter((op) => op.kind === 'reply')
      expect(replies.length).toBeGreaterThan(repliesBeforeTurnEnd)
      expect(
        replies.some((m) =>
          String(m.content ?? '').includes('Added the 8pm rollback drill to the checklist.')
        )
      ).toBe(true)
    })

    const opsBeforeDup = larkServer.ops.length
    const dup = await continueNativeChatInConnector(
      { store, getSeam: () => seam, larkHost },
      { bot, sessionId: NATIVE_SESSION_ID, agent: 'claude', channel: 'lark' }
    )
    expect(dup).toMatchObject({
      status: 'already_linked',
      alreadyLinked: true,
      channel: 'lark',
      externalId: result.externalId
    })
    expect(larkServer.ops.length).toBe(opsBeforeDup)
    abort.abort()
  })

  it('recalls the Step 1 anchor card and writes zero links when Step 2 reply_in_thread fails, and never overwrites an existing group link', async () => {
    const bot: Bot = makeTestBot({
      id: 'bot_rollback',
      name: 'Atlas',
      folderWorkspaceId: 'folder_rollback',
      larkApps: [{ appId: FEISHU_APP_ID, region: 'feishu', botName: 'Atlas' }]
    })
    const store = makeMemoryLinkStore(bot.folderWorkspaceId)
    const seam = { signal: new AbortController().signal, attachExistingLink: vi.fn() }
    const deleteMessage = vi.fn(async () => {})
    const stateStore = new LarkStateStore(':memory:')
    const fakeLarkHost = {
      ownerPlace: async () => ({
        externalId: `${FEISHU_APP_ID}:open_id:${OWNER_OPEN_ID}`,
        lastUsedAt: 100
      }),
      getRestClient: () => ({
        sendMessage: async () => ({ messageId: 'om_orphan_1', chatId: 'oc_dm_1' }),
        replyMessage: async () => {
          throw new Error('reply_in_thread_denied')
        },
        deleteMessage
      }),
      wsManager: { getConnectionState: () => 'connected' as const },
      stateStore,
      bridge: { startWatching: vi.fn() },
      repliesFilled: vi.fn()
    }

    await expect(
      continueNativeChatInConnector(
        { store, getSeam: () => seam, larkHost: fakeLarkHost },
        { bot, sessionId: NATIVE_SESSION_ID, agent: 'claude', channel: 'lark' }
      )
    ).rejects.toMatchObject({ code: 'topic_reply_failed' })
    expect(deleteMessage).toHaveBeenCalledWith('om_orphan_1')
    expect(findLinksForSession(store, NATIVE_SESSION_ID)).toHaveLength(0)

    const groupLink: ExternalConversationLink = {
      source: 'lark',
      externalId: `${FEISHU_APP_ID}:omt_group_999`,
      sessionId: NATIVE_SESSION_ID,
      agent: 'claude',
      paneKey: chatPaneKey(NATIVE_SESSION_ID),
      bot: { kind: 'bot', botId: bot.id },
      opener: { role: 'member', name: 'Sam' },
      createdAt: 1234
    }
    writeLink(
      store,
      { worktreeId: folderWorkspaceKey(bot.folderWorkspaceId), sshHostId: null },
      groupLink
    )
    const existing = await continueNativeChatInConnector(
      { store, getSeam: () => seam, larkHost: fakeLarkHost },
      { bot, sessionId: NATIVE_SESSION_ID, agent: 'claude' }
    )
    expect(existing).toMatchObject({
      status: 'already_linked',
      alreadyLinked: true,
      externalId: `${FEISHU_APP_ID}:omt_group_999`
    })
    expect(findLinkForSession(store, NATIVE_SESSION_ID)?.link.externalId).toBe(
      `${FEISHU_APP_ID}:omt_group_999`
    )

    // Failed stateStore.flush({ throwOnError: true }) recalls the anchor and writes 0 links,
    // and reports recall failure explicitly when DELETE also fails.
    const store2 = makeMemoryLinkStore(bot.folderWorkspaceId)
    const failingFlushHost = {
      ...fakeLarkHost,
      getRestClient: () => ({
        sendMessage: async () => ({ messageId: 'om_flush_fail_1', chatId: 'oc_dm_1' }),
        replyMessage: async () => ({ messageId: 'om_open_1', threadId: 'omt_flush_1' }),
        deleteMessage: async () => {
          throw new Error('delete_denied')
        }
      }),
      stateStore: Object.assign(new LarkStateStore(':memory:'), {
        flush: async () => {
          throw new Error('disk_full')
        }
      })
    }
    await expect(
      continueNativeChatInConnector(
        { store: store2, getSeam: () => seam, larkHost: failingFlushHost },
        { bot, sessionId: SECOND_SESSION_ID, agent: 'claude', channel: 'lark' }
      )
    ).rejects.toMatchObject({
      code: 'topic_reply_failed',
      details: {
        rootMessageId: 'om_flush_fail_1',
        anchorRecalled: false,
        recallError: 'delete_denied'
      }
    })
    expect(findLinksForSession(store2, SECOND_SESSION_ID)).toHaveLength(0)
  })

  it('captures an in-flight turn completion that fires during openAnchorThread and enqueues it once before afterLinked', async () => {
    const bot: Bot = makeTestBot({
      id: 'bot_mid_turn',
      name: 'Atlas',
      folderWorkspaceId: 'folder_mid_turn',
      larkApps: [{ appId: FEISHU_APP_ID, region: 'feishu', botName: 'Atlas' }]
    })
    const store = makeMemoryLinkStore(bot.folderWorkspaceId)
    const seam = { signal: new AbortController().signal, attachExistingLink: vi.fn() }
    const events: string[] = []
    let emitCompletion:
      | ((c: { sessionId: string; turnId: string; completedAt: number }) => void)
      | null = null
    const fakeLarkHost = {
      ownerPlace: async () => ({
        externalId: `${FEISHU_APP_ID}:open_id:${OWNER_OPEN_ID}`,
        lastUsedAt: 100
      }),
      getRestClient: () => ({
        sendMessage: async () => ({ messageId: 'om_mid_1', chatId: 'oc_dm_1' }),
        replyMessage: async () => {
          // Turn finishes while Step 2 is awaiting network I/O (duplicate event tests dedup).
          emitCompletion?.({
            sessionId: NATIVE_SESSION_ID,
            turnId: 'turn_mid_1',
            completedAt: 55_000
          })
          emitCompletion?.({
            sessionId: NATIVE_SESSION_ID,
            turnId: 'turn_mid_1',
            completedAt: 55_000
          })
          return { messageId: 'om_mid_open_1', threadId: 'omt_mid_1' }
        },
        deleteMessage: vi.fn(async () => {})
      }),
      wsManager: { getConnectionState: () => 'connected' as const },
      stateStore: new LarkStateStore(':memory:'),
      bridge: { startWatching: vi.fn() },
      repliesFilled: vi.fn(() => {
        events.push('repliesFilled')
      })
    }

    const enqueued: string[] = []
    const res = await continueNativeChatInConnector(
      {
        store,
        getSeam: () => seam,
        larkHost: fakeLarkHost,
        watchTurnCompletion: (_ids, onCompleted) => {
          emitCompletion = onCompleted
          return () => {
            emitCompletion = null
          }
        },
        enqueueCapturedTurnReply: async (link, completion) => {
          events.push(`enqueue:${link.externalId}:${completion.turnId}`)
          enqueued.push(completion.turnId)
        }
      },
      { bot, sessionId: NATIVE_SESSION_ID, agent: 'claude', channel: 'lark' }
    )
    expect(res.status).toBe('continued')
    expect(enqueued).toEqual(['turn_mid_1'])
    expect(events).toEqual([`enqueue:${FEISHU_APP_ID}:omt_mid_1:turn_mid_1`, 'repliesFilled'])
  })

  it('routes by explicit appId across Feishu + Lark apps on the same Bot and rejects cross-bot / unpaired / unknown appIds', async () => {
    larkServer = new FakeLarkServer()
    for (const [appId, botOpenId, botName] of [
      [FEISHU_APP_ID, 'ou_bot_feishu', 'Feishu Helper'],
      [LARK_INTL_APP_ID, 'ou_bot_lark', 'Global Lark Bot'],
      [OTHER_BOT_APP_ID, 'ou_bot_other', 'Other Bot App'],
      [UNPAIRED_APP_ID, 'ou_bot_unpaired', 'Unpaired App']
    ] as const) {
      larkServer.registerApp({ appId, appSecret: 'secret', botOpenId, botName })
    }
    await larkServer.start()

    const bot: Bot = makeTestBot({
      id: 'bot_multi',
      name: 'MultiBot',
      folderWorkspaceId: 'folder_multi',
      larkApps: [
        { appId: FEISHU_APP_ID, region: 'feishu', botName: 'Feishu Helper' },
        { appId: LARK_INTL_APP_ID, region: 'lark', botName: 'Global Lark Bot' },
        { appId: UNPAIRED_APP_ID, region: 'lark', botName: 'Unpaired App' }
      ]
    })
    const otherBot: Bot = makeTestBot({
      id: 'bot_other',
      name: 'OtherBot',
      folderWorkspaceId: 'folder_other',
      larkApps: [{ appId: OTHER_BOT_APP_ID, region: 'feishu', botName: 'Other Bot App' }]
    })

    const store = makeMemoryLinkStore(bot.folderWorkspaceId)
    const { chatHost } = makeFakeChatHost([], [NATIVE_SESSION_ID, SECOND_SESSION_ID])
    const seam = new ExternalConversationSeam({
      store,
      receipts,
      onWorkspaceRemoved: () => () => {},
      readHookRow: () => null,
      onAgentPaneChange: () => () => {},
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test chat host stub returned by chatHost.current().
      chatHost: () => chatHost.current() as never
    })

    const credentialStore = new LarkCredentialStore(join(tempDir, 'lark-creds.json'))
    await credentialStore.saveApp({
      appId: FEISHU_APP_ID,
      appSecret: 'secret',
      region: 'feishu',
      botId: bot.id,
      botName: 'Feishu Helper',
      botOpenId: 'ou_bot_feishu',
      ownerOpenId: 'ou_owner_feishu'
    })
    await credentialStore.saveApp({
      appId: LARK_INTL_APP_ID,
      appSecret: 'secret',
      region: 'lark',
      botId: bot.id,
      botName: 'Global Lark Bot',
      botOpenId: 'ou_bot_lark',
      ownerOpenId: 'ou_owner_lark'
    })
    await credentialStore.saveApp({
      appId: OTHER_BOT_APP_ID,
      appSecret: 'secret',
      region: 'feishu',
      botId: otherBot.id,
      botName: 'Other Bot App',
      botOpenId: 'ou_bot_other',
      ownerOpenId: 'ou_owner_other'
    })
    await credentialStore.saveApp({
      appId: UNPAIRED_APP_ID,
      appSecret: 'secret',
      region: 'lark',
      botId: bot.id,
      botName: 'Unpaired App',
      botOpenId: 'ou_bot_unpaired'
    })

    const stateStore = new LarkStateStore(':memory:')
    stateStore.recordSeenPerson(FEISHU_APP_ID, 'ou_owner_feishu', 'Alex', 50_000, 'oc_dm_feishu')
    stateStore.recordSeenPerson(LARK_INTL_APP_ID, 'ou_owner_lark', 'Alex', 10_000, 'oc_dm_lark')

    larkHost = new LarkHostService({
      userDataPath: tempDir,
      credentialStore,
      stateStore,
      domainOverride: larkServer.baseUrl,
      isEnabled: () => true,
      getBots: () => [bot, otherBot],
      seam: () => seam,
      host: () => makeFakeConversationHost(bot.id, bot.folderWorkspaceId, chatHost)
    })
    for (const app of await credentialStore.listApps()) {
      await larkHost.connectApp(app)
    }
    vi.spyOn(larkHost.wsManager, 'getConnectionState').mockReturnValue('connected')

    const runtime = { store, getSeam: () => seam, larkHost, getOrchestrationDb: () => db }

    for (const rejectedAppId of [OTHER_BOT_APP_ID, UNPAIRED_APP_ID, UNKNOWN_APP_ID]) {
      await expect(
        continueNativeChatInConnector(runtime, {
          bot,
          sessionId: NATIVE_SESSION_ID,
          agent: 'claude',
          channel: 'lark',
          appId: rejectedAppId
        })
      ).rejects.toMatchObject({ code: 'channel_unavailable' })
    }
    expect(larkServer.ops).toHaveLength(0)
    expect(findLinkForSession(store, NATIVE_SESSION_ID)).toBeNull()

    const larkRes = await continueNativeChatInConnector(runtime, {
      bot,
      sessionId: NATIVE_SESSION_ID,
      agent: 'claude',
      channel: 'lark',
      appId: LARK_INTL_APP_ID,
      record: { conversationName: 'Global rollout' }
    })
    expect(larkRes).toMatchObject({
      status: 'continued',
      channel: 'lark',
      appId: LARK_INTL_APP_ID,
      alreadyLinked: false
    })
    expect(larkRes.externalId.startsWith(`${LARK_INTL_APP_ID}:`)).toBe(true)
    expect(larkServer.ops.some((op) => op.kind === 'send' && op.targetId === 'ou_owner_lark')).toBe(
      true
    )
    expect(larkServer.ops.some((op) => op.targetId === 'ou_owner_feishu')).toBe(false)

    const feishuRes = await continueNativeChatInConnector(runtime, {
      bot,
      sessionId: SECOND_SESSION_ID,
      agent: 'claude',
      channel: 'lark',
      appId: FEISHU_APP_ID,
      record: { conversationName: 'Feishu rollout' }
    })
    expect(feishuRes).toMatchObject({
      status: 'continued',
      channel: 'lark',
      appId: FEISHU_APP_ID,
      alreadyLinked: false
    })
    expect(feishuRes.externalId.startsWith(`${FEISHU_APP_ID}:`)).toBe(true)
    expect(
      larkServer.ops.some((op) => op.kind === 'send' && op.targetId === 'ou_owner_feishu')
    ).toBe(true)
  })
})
