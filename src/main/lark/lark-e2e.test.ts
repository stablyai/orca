import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import type { Bot } from '../../shared/bot-types'
import { makeTestBot } from '../bots/bot.test-fixture'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type {
  ConversationEvent,
  ConversationWatchListener
} from '../external-conversations/external-conversation-events'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { FakeLarkServer } from './__tests__/fake-lark-server'
import { larkReplyAccount } from './lark-bridge'
import { LarkCredentialStore } from './lark-credential-store'
import { LarkHostService } from './lark-host-service'
import { beginLarkRegistration, pollLarkRegistration } from './lark-register-client'
import { LarkRestClient } from './lark-rest-client'
import { LarkStateStore } from './lark-state-store'

const APP_SCOUT = 'cli_a1b2c3d4e5f60001'
const APP_PIP = 'cli_a1b2c3d4e5f60002'
const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')

function makeSeamAndOutbox() {
  const listeners = new Set<ConversationWatchListener>()
  const linked = new Set<string>()
  const starts: { externalId: string; botId: string; prompt: string; role?: string }[] = []
  const sends: { externalId: string; text: string }[] = []
  const answers: { externalId: string; promptId: string; answer: unknown }[] = []
  const rows: JournalConnectorReplyRow[] = []

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test seam implements only methods invoked by LarkBridge.
  const seam = {
    watch: (_host: unknown, l: ConversationWatchListener) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    linkedChat: (key: { externalId: string }) =>
      linked.has(key.externalId) ? { sessionId: `sess_${key.externalId}` } : null,
    start: async (
      _host: unknown,
      key: { externalId: string },
      _deliveryId: string,
      input: { target: { botId: string }; prompt: string; asker?: { role: string } }
    ) => {
      linked.add(key.externalId)
      starts.push({
        externalId: key.externalId,
        botId: input.target.botId,
        prompt: input.prompt,
        role: input.asker?.role
      })
      return { conversation: key, initial: { outcome: 'accepted' as const } }
    },
    send: async (
      _host: unknown,
      key: { externalId: string },
      _deliveryId: string,
      msg: { text: string }
    ) => {
      sends.push({ externalId: key.externalId, text: msg.text })
      return { outcome: 'accepted' as const }
    },
    answer: async (
      _host: unknown,
      key: { externalId: string },
      promptId: string,
      answer: unknown
    ) => {
      answers.push({ externalId: key.externalId, promptId, answer })
      return { outcome: 'accepted' as const }
    },
    cancel: async () => ({ outcome: 'accepted' as const })
  } as unknown as ExternalConversationSeam

  const journal: ConnectorReplyJournal = {
    read: async () => [...rows],
    readOwed: async (account) => rows.filter((r) => r.account === account && r.fill !== undefined),
    fillOutcomes: async () => true,
    sent: async (keys) => {
      for (const k of keys) {
        const idx = rows.findIndex((r) => r.account === k.account && r.deliveryId === k.deliveryId)
        if (idx !== -1) {
          rows.splice(idx, 1)
        }
      }
    }
  }

  return {
    seam,
    journal,
    rows,
    starts,
    sends,
    answers,
    emit: (ev: ConversationEvent) => listeners.forEach((l) => l(ev))
  }
}

describe('Feishu/Lark connector end-to-end (fake WS + REST + QR registration)', () => {
  const dirs: string[] = []
  const servers: FakeLarkServer[] = []
  const services: LarkHostService[] = []
  let previousSecretStore: PropertyDescriptor | undefined

  beforeEach(() => {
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
    for (const d of dirs.splice(0)) {
      rmSync(d, { recursive: true, force: true })
    }
  })

  it('exercises QR domain auto-switch, DM/group threading, >24KB upload, approval buttons, reconnect dedup, and deletion', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lark-e2e-'))
    dirs.push(dir)

    // 1) Symmetric QR domain auto-switch: start on feishu, server reports tenant_brand=lark, poll completes on lark.
    let regStep = 0
    const mockFetch: typeof fetch = async (url, init) => {
      const body = String(init?.body ?? '')
      if (body.includes('action=init')) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      }
      if (body.includes('action=begin')) {
        return new Response(
          JSON.stringify({
            device_code: 'dev_e2e_1',
            verification_uri_complete:
              'https://accounts.feishu.cn/oauth/v1/app/registration?code=E2E1',
            interval: 5,
            expire_in: 600
          }),
          { status: 200 }
        )
      }
      regStep += 1
      if (regStep === 1 && String(url).includes('feishu')) {
        return new Response(
          JSON.stringify({ error: 'authorization_pending', user_info: { tenant_brand: 'lark' } }),
          { status: 200 }
        )
      }
      return new Response(
        JSON.stringify({
          client_id: APP_SCOUT,
          client_secret: 'sec_scout_e2e',
          user_info: { open_id: 'ou_owner_maya' }
        }),
        { status: 200 }
      )
    }
    const session = await beginLarkRegistration(
      { region: 'feishu', botName: 'Scout' },
      { fetchImpl: mockFetch, now: () => 1_700_000_000_000 }
    )
    const switched = await pollLarkRegistration(session, {
      fetchImpl: mockFetch,
      now: () => 1_700_000_005_000
    })
    expect(switched).toMatchObject({ status: 'domain_switched', region: 'lark' })
    const completed = await pollLarkRegistration(
      { ...session, region: 'lark' },
      { fetchImpl: mockFetch, now: () => 1_700_000_010_000 }
    )
    expect(completed).toMatchObject({
      status: 'completed',
      clientId: APP_SCOUT,
      clientSecret: 'sec_scout_e2e',
      region: 'lark',
      ownerOpenId: 'ou_owner_maya'
    })

    // 2) Boot fake WS/REST server with Scout (initially pending admin approval) + Pip apps.
    const server = new FakeLarkServer()
    server.registerApp({
      appId: APP_SCOUT,
      appSecret: 'sec_scout_e2e',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout',
      activateStatus: 1,
      groupMsgMissing: true
    })
    server.registerApp({
      appId: APP_PIP,
      appSecret: 'sec_pip_e2e',
      botOpenId: 'ou_bot_pip',
      botName: 'Pip'
    })
    await server.start()
    servers.push(server)

    const bots: Bot[] = [
      makeTestBot({
        id: 'bot-scout',
        name: 'Scout',
        members: [
          { id: 'ou_member_daniel', name: 'Daniel Cho', source: 'lark', workspaceId: APP_SCOUT }
        ]
      }),
      makeTestBot({
        id: 'bot-pip',
        name: 'Pip',
        members: [
          // Stamped for APP_SCOUT only: must NOT authorize Daniel on APP_PIP.
          { id: 'ou_member_daniel', name: 'Daniel Cho', source: 'lark', workspaceId: APP_SCOUT }
        ]
      })
    ]
    const credStore = new LarkCredentialStore(join(dir, 'apps.enc'))
    const stateStore = new LarkStateStore(join(dir, 'lark-state.json'))
    const { seam, journal, rows, starts, sends, answers, emit } = makeSeamAndOutbox()

    await credStore.saveApp({
      appId: APP_SCOUT,
      appSecret: 'sec_scout_e2e',
      region: 'lark',
      botId: 'bot-scout',
      ownerOpenId: 'ou_owner_maya',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout',
      groupMsgStatus: 'pending_admin'
    })
    await credStore.saveApp({
      appId: APP_PIP,
      appSecret: 'sec_pip_e2e',
      region: 'feishu',
      botId: 'bot-pip',
      ownerOpenId: 'ou_owner_maya',
      botOpenId: 'ou_bot_pip',
      botName: 'Pip'
    })

    const service = new LarkHostService({
      userDataPath: dir,
      getBots: () => bots,
      seam: () => seam,
      host: () => ({}),
      replyJournal: () => journal,
      credentialStore: credStore,
      stateStore,
      isEnabled: () => true,
      domainOverride: server.baseUrl,
      now: () => 1_700_000_020_000
    })
    services.push(service)
    await service.start()
    await server.waitForClient(APP_SCOUT)
    await server.waitForClient(APP_PIP)

    // 2b) Direct messages: owner DM routes in, outsider DM is blocked, and app-A member is rejected on app-B.
    await server.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_owner_maya' }, sender_type: 'user' },
      message: {
        message_id: 'om_e2e_dm_owner',
        chat_id: 'oc_e2e_dm_maya',
        chat_type: 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text: 'owner dm hello' })
      }
    })
    await vi.waitFor(() =>
      expect(
        starts.some(
          (s) => s.botId === 'bot-scout' && s.prompt === 'owner dm hello' && s.role === 'owner'
        )
      ).toBe(true)
    )

    await server.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_outsider_eve' }, sender_type: 'user' },
      message: {
        message_id: 'om_e2e_dm_outsider',
        chat_id: 'oc_e2e_dm_eve',
        chat_type: 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text: 'outsider secret request' })
      }
    })
    await vi.waitFor(() =>
      expect(
        server.ops.some((op) => op.kind === 'reply' && op.targetId === 'om_e2e_dm_outsider')
      ).toBe(true)
    )
    expect(starts.some((s) => s.prompt === 'outsider secret request')).toBe(false)

    // Daniel is only a member of APP_SCOUT; DMing APP_PIP must be blocked while Pip's owner DM still routes.
    await server.pushEvent(APP_PIP, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_member_daniel' }, sender_type: 'user' },
      message: {
        message_id: 'om_e2e_cross_app',
        chat_id: 'oc_e2e_dm_pip_daniel',
        chat_type: 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text: 'cross app daniel attempt' })
      }
    })
    await server.pushEvent(APP_PIP, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_owner_maya' }, sender_type: 'user' },
      message: {
        message_id: 'om_e2e_pip_owner',
        chat_id: 'oc_e2e_dm_pip_maya',
        chat_type: 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text: 'pip owner sentinel' })
      }
    })
    await vi.waitFor(() =>
      expect(starts.some((s) => s.botId === 'bot-pip' && s.prompt === 'pip owner sentinel')).toBe(
        true
      )
    )
    await vi.waitFor(() =>
      expect(
        server.ops.some((op) => op.kind === 'reply' && op.targetId === 'om_e2e_cross_app')
      ).toBe(true)
    )
    expect(
      starts.some((s) => s.botId === 'bot-pip' && s.prompt === 'cross app daniel attempt')
    ).toBe(false)

    // 3) Group @mention -> native thread + approval card (member rejected, owner accepted) + >24 KB reply.md upload.
    await server.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_member_daniel' }, sender_type: 'user' },
      message: {
        message_id: 'om_e2e_root',
        chat_id: 'oc_e2e_group',
        chat_type: 'group',
        message_type: 'text',
        content: JSON.stringify({ text: '@_user_1 generate full report' }),
        mentions: [{ key: '@_user_1', id: { open_id: 'ou_bot_scout' }, name: 'Scout' }]
      }
    })
    await vi.waitFor(() =>
      expect(starts.some((s) => s.prompt === 'generate full report')).toBe(true)
    )
    const threadExternalId = starts.find((s) => s.prompt === 'generate full report')!.externalId

    emit({
      kind: 'prompt',
      conversation: { source: 'lark', externalId: threadExternalId },
      worktreeId: 'ws-scout',
      paneKey: 'pane:1',
      prompt: {
        promptId: 'prompt_e2e_1',
        kind: 'approval',
        tool: 'Bash',
        summary: '`pnpm build`',
        options: [
          { id: 'allow', label: 'Allow' },
          { id: 'deny', label: 'Deny' }
        ],
        raisedBy: 'conversation'
      }
    })
    await vi.waitFor(() =>
      expect(server.ops.some((op) => op.content?.includes('Approve Bash'))).toBe(true)
    )
    const promptOp = server.ops.find((op) => op.content?.includes('Approve Bash'))!

    const memberReject = await server.pushEvent(APP_SCOUT, 'card.action.trigger', {
      operator: { open_id: 'ou_member_daniel' },
      action: {
        tag: 'button',
        value: { action: 'answer', promptId: 'prompt_e2e_1', optionId: 'allow' }
      },
      context: { open_message_id: promptOp.messageId, open_chat_id: 'oc_e2e_group' }
    })
    expect(memberReject.ackData).toEqual({
      toast: { type: 'warning', content: 'Only the owner can approve this.' }
    })
    const ownerApprove = await server.pushEvent(APP_SCOUT, 'card.action.trigger', {
      operator: { open_id: 'ou_owner_maya' },
      action: {
        tag: 'button',
        value: { action: 'answer', promptId: 'prompt_e2e_1', optionId: 'allow' }
      },
      context: { open_message_id: promptOp.messageId, open_chat_id: 'oc_e2e_group' }
    })
    expect(ownerApprove.ackData).toEqual({ toast: { type: 'success', content: 'Response sent.' } })
    expect(answers).toHaveLength(1)

    // >24 KB answer via shared outbox triggers summary card + reply.md file upload.
    rows.push({
      account: larkReplyAccount(APP_SCOUT),
      deliveryId: 'om_e2e_root',
      conversation: { source: 'lark', externalId: threadExternalId },
      sessionId: 'sess_e2e',
      epoch: 'ep_1',
      messageId: 'm_1',
      queued: false,
      fill: {
        outcome: 'answered',
        answerDeliveryId: 'om_e2e_root',
        prose: 'A'.repeat(26_000),
        tookMs: 5_000,
        filledAt: 1_700_000_025_000
      }
    })
    service.repliesFilled()
    await vi.waitFor(() => expect(server.ops.some((op) => op.msgType === 'file')).toBe(true))
    expect(server.uploads.some((u) => u.fileName === 'reply.md')).toBe(true)

    // 4) Pending-admin probe reports pending_admin first, then upgrades to active after admin approves.
    const restClient = new LarkRestClient({
      appId: APP_SCOUT,
      appSecret: 'sec_scout_e2e',
      region: 'lark',
      baseUrl: server.baseUrl
    })
    const pendingProbe = await restClient.probeAccess()
    expect(pendingProbe.status).toBe('pending_admin')
    expect(pendingProbe.groupMsgStatus).toBe('pending_admin')

    server.registerApp({
      appId: APP_SCOUT,
      appSecret: 'sec_scout_e2e',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout',
      activateStatus: 2,
      groupMsgMissing: false,
      // The probe reads one chat's messages; with no chat it reports the scope as untested.
      chats: [{ chatId: 'oc_probe_group', name: 'Deploys', members: [] }]
    })
    const approvedProbe = await restClient.probeAccess()
    expect(approvedProbe.status).toBe('connected')
    expect(approvedProbe.groupMsgStatus).toBe('active')

    // 5) Unmentioned thread follow-up routes in; forced WS drop + reconnect deduplicates replayed message_id.
    await server.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_member_daniel' }, sender_type: 'user' },
      message: {
        message_id: 'om_e2e_followup',
        chat_id: 'oc_e2e_group',
        chat_type: 'group',
        thread_id: 'omt_om_e2e_root',
        root_id: 'om_e2e_root',
        message_type: 'text',
        content: JSON.stringify({ text: 'follow up question' })
      }
    })
    await vi.waitFor(() =>
      expect(sends.filter((s) => s.text === 'follow up question')).toHaveLength(1)
    )

    const connectsBeforeDrop = server.connectCounts.get(APP_SCOUT) ?? 0
    server.forceDisconnect(APP_SCOUT)
    await vi.waitFor(() =>
      expect(server.connectCounts.get(APP_SCOUT)).toBeGreaterThan(connectsBeforeDrop)
    )
    await server.waitForClient(APP_SCOUT)

    // Duplicate delivery of om_e2e_followup after reconnect is dropped by JSON state dedup.
    await server.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_member_daniel' }, sender_type: 'user' },
      message: {
        message_id: 'om_e2e_followup',
        chat_id: 'oc_e2e_group',
        chat_type: 'group',
        thread_id: 'omt_om_e2e_root',
        root_id: 'om_e2e_root',
        message_type: 'text',
        content: JSON.stringify({ text: 'follow up question' })
      }
    })
    // Push a sentinel in the same thread so the duplicate handler has definitely finished before asserting.
    await server.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_member_daniel' }, sender_type: 'user' },
      message: {
        message_id: 'om_e2e_sentinel',
        chat_id: 'oc_e2e_group',
        chat_type: 'group',
        thread_id: 'omt_om_e2e_root',
        root_id: 'om_e2e_root',
        message_type: 'text',
        content: JSON.stringify({ text: 'after reconnect sentinel' })
      }
    })
    await vi.waitFor(() =>
      expect(sends.some((s) => s.text === 'after reconnect sentinel')).toBe(true)
    )
    expect(sends.filter((s) => s.text === 'follow up question')).toHaveLength(1)

    // 6) Deletion cleanup revokes Scout's socket, deletes secret, purges state; Pip stays connected.
    await service.forgetBot('bot-scout')
    expect(service.wsManager.getConnectionState(APP_SCOUT)).toBe('disconnected')
    expect(await credStore.getApp(APP_SCOUT)).toBeNull()
    expect(stateStore.listThreadsForApp(APP_SCOUT)).toEqual([])
    await vi.waitFor(() => expect(service.wsManager.getConnectionState(APP_PIP)).toBe('connected'))
  })
})
