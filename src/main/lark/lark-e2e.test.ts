import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import { CONNECTOR_PROMPT_LIMITS } from '../../shared/connector-prompt-contract'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import type { Bot } from '../../shared/bot-types'
import { makeTestBot } from '../bots/bot.test-fixture'
import { claudeApprovalItem } from '../claude/structured/journal/claude-structured-prompt-items'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { pendingChatPrompt } from '../external-conversations/external-conversation-chat-prompts'
import type { ConversationChat } from '../external-conversations/external-conversation-chat'
import type {
  ConversationEvent,
  ConversationWatchListener
} from '../external-conversations/external-conversation-events'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { FakeLarkServer } from './__tests__/fake-lark-server'
import { larkReplyAccount } from './lark-message-text'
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

    // 3) Group @mention -> native thread + approval card (stranger rejected, invited member accepted) + >20 KB continuation reply.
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

    const strangerReject = await server.pushEvent(APP_SCOUT, 'card.action.trigger', {
      operator: { open_id: 'ou_stranger_nora' },
      action: {
        tag: 'button',
        value: { action: 'answer', promptId: 'prompt_e2e_1', optionId: 'allow' }
      },
      context: { open_message_id: promptOp.messageId, open_chat_id: 'oc_e2e_group' }
    })
    expect(strangerReject.ackData).toEqual({
      toast: { type: 'warning', content: 'Only authorized members can answer Scout.' }
    })
    expect(answers).toHaveLength(0)

    const memberApprove = await server.pushEvent(APP_SCOUT, 'card.action.trigger', {
      operator: { open_id: 'ou_member_daniel' },
      action: {
        tag: 'button',
        value: { action: 'answer', promptId: 'prompt_e2e_1', optionId: 'allow' }
      },
      context: { open_message_id: promptOp.messageId, open_chat_id: 'oc_e2e_group' }
    })
    expect(memberApprove.ackData).toEqual({ toast: { type: 'success', content: 'Response sent.' } })
    expect(answers).toHaveLength(1)

    // >20 KB answer via shared outbox patches the final card and posts continuation replies.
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
    const hasContinuation = () =>
      server.ops.some((op) => op.msgType === 'text' && op.content?.includes('(2/2)'))
    await vi.waitFor(() => expect(hasContinuation()).toBe(true))
    expect(server.ops.some((op) => op.msgType === 'file')).toBe(false)

    // 4) Probe separates inactive app (pending_enable) from missing group-read (pending_admin) and active.
    const restClient = new LarkRestClient({
      appId: APP_SCOUT,
      appSecret: 'sec_scout_e2e',
      region: 'lark',
      baseUrl: server.baseUrl
    })
    const inactiveProbe = await restClient.probeAccess()
    expect(inactiveProbe.status).toBe('pending_enable')
    expect(inactiveProbe.groupMsgStatus).toBe('pending_admin')
    expect(inactiveProbe.appEnabled).toBe(false)

    const scoutBase = {
      appId: APP_SCOUT,
      appSecret: 'sec_scout_e2e',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout',
      activateStatus: 2,
      chats: [{ chatId: 'oc_probe_group', name: 'Deploys', members: [] }]
    }
    server.registerApp({ ...scoutBase, groupMsgMissing: true })
    const pendingProbe = await restClient.probeAccess()
    expect(pendingProbe.status).toBe('pending_admin')
    expect(pendingProbe.groupMsgStatus).toBe('pending_admin')
    expect(pendingProbe.appEnabled).toBe(true)

    // The probe reads one chat's messages; with no chat it reports the scope as untested.
    server.registerApp({ ...scoutBase, groupMsgMissing: false })
    const approvedProbe = await restClient.probeAccess()
    expect(approvedProbe.status).toBe('connected')
    expect(approvedProbe.groupMsgStatus).toBe('active')
    expect(approvedProbe.appEnabled).toBe(true)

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

  it('clears pending_admin and notifies state listeners on manual pairing, renders Bash commands on approvals, and never shows raw open_id on resolved cards', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lark-e2e-bugs-'))
    dirs.push(dir)

    const server = new FakeLarkServer()
    server.registerApp({
      appId: APP_SCOUT,
      appSecret: 'sec_scout_pair',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout',
      activateStatus: 1,
      groupMsgMissing: true
    })
    await server.start()
    servers.push(server)

    const bots: Bot[] = [makeTestBot({ id: 'bot-scout', name: 'Scout' })]
    const credStore = new LarkCredentialStore(join(dir, 'apps.enc'))
    const stateStore = new LarkStateStore(join(dir, 'lark-state.json'))
    const { seam, journal, starts, answers, emit } = makeSeamAndOutbox()

    // Connect before version release: unpaired, pending_admin, no tenant/owner names yet.
    await credStore.saveApp({
      appId: APP_SCOUT,
      appSecret: 'sec_scout_pair',
      region: 'lark',
      botId: 'bot-scout',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout',
      groupMsgStatus: 'pending_admin'
    })

    let stateChangeCount = 0
    const pairedRecords: {
      botId: string
      appId: string
      ownerOpenId: string
      metadata?: { ownerName?: string; tenantName?: string; botName?: string }
    }[] = []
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
      now: () => 1_700_000_050_000,
      onOwnerPaired: async (botId, appId, ownerOpenId, metadata) => {
        pairedRecords.push({ botId, appId, ownerOpenId, metadata })
      },
      onStateChanged: () => {
        stateChangeCount += 1
      }
    })
    services.push(service)
    await service.start()
    await server.waitForClient(APP_SCOUT)

    const beforePair = (await service.listAppStates('bot-scout'))[0]!
    expect(beforePair.ownerOpenId).toBeUndefined()
    expect(beforePair.groupMsgStatus).toBe('pending_admin')
    expect(beforePair.pairingCode).toMatch(/^\d{6}$/)

    // App version is published in Lark Console before user sends `pair <code>` (no extra tenant/contact scopes).
    server.registerApp({
      appId: APP_SCOUT,
      appSecret: 'sec_scout_pair',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout',
      activateStatus: 2,
      groupMsgMissing: false,
      chats: [{ chatId: 'oc_group_1', name: 'Ops', members: [] }]
    })
    const changesBeforePair = stateChangeCount

    await server.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_owner_maya' }, sender_type: 'user' },
      message: {
        message_id: 'om_pair_dm',
        chat_id: 'oc_dm_maya',
        chat_type: 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text: `pair ${beforePair.pairingCode}` })
      }
    })

    await vi.waitFor(() =>
      expect(server.ops.some((op) => op.content?.includes('Owner linked.'))).toBe(true)
    )
    const afterPair = (await service.listAppStates('bot-scout'))[0]!
    expect(afterPair.ownerOpenId).toBe('ou_owner_maya')
    expect(afterPair.pairingCode).toBeUndefined()
    expect(afterPair.groupMsgStatus).toBe('active')
    expect(afterPair.apiErrors).toEqual([])
    expect(stateChangeCount).toBeGreaterThan(changesBeforePair)
    expect(pairedRecords).toEqual([
      expect.objectContaining({
        botId: 'bot-scout',
        appId: APP_SCOUT,
        ownerOpenId: 'ou_owner_maya'
      })
    ])

    // Send a DM so a turn is active, then emit a real Claude Bash approval projected via pendingChatPrompt.
    await server.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_owner_maya' }, sender_type: 'user' },
      message: {
        message_id: 'om_bash_dm',
        chat_id: 'oc_dm_maya',
        chat_type: 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text: 'run temp script' })
      }
    })
    await vi.waitFor(() => expect(starts.some((s) => s.prompt === 'run temp script')).toBe(true))
    const externalId = starts.find((s) => s.prompt === 'run temp script')!.externalId

    const projectBash = (promptKey: string, description: string, command: string) => {
      const body = claudeApprovalItem({
        requestId: `req-${promptKey}`,
        promptKey,
        toolUseId: `tu-${promptKey}`,
        toolName: 'Bash',
        kind: 'approval',
        displayName: 'Bash',
        description,
        input: { command, description },
        suggestions: [],
        questionIds: [],
        settle: () => undefined
      })
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal ConversationChat stub supplying publishedWork for pendingChatPrompt.
      const fakeChat = {
        publishedWork: () => ({
          actionablePrompts: [{ itemId: `item_${promptKey}`, revision: 1, observedAt: 1, body }]
        })
      } as unknown as ConversationChat
      return pendingChatPrompt(fakeChat, {
        source: 'lark',
        externalId,
        sessionId: 'sess_bash',
        agent: 'claude',
        paneKey: 'pane:1',
        bot: { kind: 'bot-chat', botId: 'bot-scout' },
        createdAt: 1_700_000_050_000
      })
    }

    const projectedPrompt = projectBash(
      'bash_1',
      'Write test string to a temp file and print it',
      'python3 -c "print(\'hello_world\')"'
    )
    expect(projectedPrompt?.kind).toBe('approval')
    if (projectedPrompt?.kind === 'approval') {
      expect(projectedPrompt.summary).toContain('```\npython3 -c "print(\'hello_world\')"\n```')
    }

    // Long shell commands are clipped to CONNECTOR_PROMPT_LIMITS.maxTextBytes so Lark never overflows.
    const projectedHuge = projectBash(
      'bash_big',
      'Run long migration script',
      `python3 -c "${'x'.repeat(2_500)}"`
    )
    expect(projectedHuge?.kind).toBe('approval')
    if (projectedHuge?.kind === 'approval') {
      expect(Buffer.byteLength(projectedHuge.summary ?? '', 'utf-8')).toBeLessThanOrEqual(
        CONNECTOR_PROMPT_LIMITS.maxTextBytes
      )
      expect(projectedHuge.summary).toContain('Run long migration script')
      expect(projectedHuge.summary).toContain('```\npython3 -c')
      expect(projectedHuge.summary?.endsWith('\n```')).toBe(true)
    }

    emit({
      kind: 'prompt',
      conversation: { source: 'lark', externalId },
      worktreeId: 'ws-scout',
      paneKey: 'pane:1',
      prompt: { ...projectedPrompt!, raisedBy: 'conversation' }
    })
    await vi.waitFor(() =>
      expect(server.ops.some((op) => op.content?.includes('Approve Bash'))).toBe(true)
    )
    const approvalCard = server.ops.find((op) => op.content?.includes('Approve Bash'))!
    expect(approvalCard.content).toContain('Write test string to a temp file and print it')
    expect(approvalCard.content).toContain('python3 -c \\"print(\'hello_world\')\\"')

    // Clicking Allow without ownerName patches the card with generic owner wording (never raw open_id).
    await server.pushEvent(APP_SCOUT, 'card.action.trigger', {
      operator: { open_id: 'ou_owner_maya' },
      action: {
        tag: 'button',
        value: { action: 'answer', promptId: 'item_bash_1', optionId: 'allow' }
      },
      context: { open_message_id: approvalCard.messageId, open_chat_id: 'oc_dm_maya' }
    })
    expect(answers).toHaveLength(1)
    await vi.waitFor(() =>
      expect(
        server.ops.some((op) => op.kind === 'patch' && op.messageId === approvalCard.messageId)
      ).toBe(true)
    )
    const patched = server.ops.find(
      (op) => op.kind === 'patch' && op.messageId === approvalCard.messageId
    )!
    expect(patched.content).not.toContain('ou_owner_maya')
    expect(patched.content).toContain('Answered by the owner: **Allow**')

    // When ownerName is already known (e.g. QR registration), resolved card uses it without extra scopes.
    server.registerApp({
      appId: APP_PIP,
      appSecret: 'sec_pip_named',
      botOpenId: 'ou_bot_pip',
      botName: 'Pip',
      activateStatus: 2
    })
    const pipBot = makeTestBot({ id: 'bot-pip', name: 'Pip' })
    bots.push(pipBot)
    const pipCred = await credStore.saveApp({
      appId: APP_PIP,
      appSecret: 'sec_pip_named',
      region: 'lark',
      botId: 'bot-pip',
      ownerOpenId: 'ou_owner_named',
      ownerName: 'Maya Lin',
      botOpenId: 'ou_bot_pip',
      botName: 'Pip'
    })
    await service.connectApp(pipCred)
    await server.waitForClient(APP_PIP)
    await server.pushEvent(APP_PIP, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_owner_named' }, sender_type: 'user' },
      message: {
        message_id: 'om_pip_dm',
        chat_id: 'oc_dm_named',
        chat_type: 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text: 'check named' })
      }
    })
    await vi.waitFor(() => expect(starts.some((s) => s.prompt === 'check named')).toBe(true))
    const pipExternalId = starts.find((s) => s.prompt === 'check named')!.externalId
    emit({
      kind: 'prompt',
      conversation: { source: 'lark', externalId: pipExternalId },
      worktreeId: 'ws-pip',
      paneKey: 'pane:2',
      prompt: {
        promptId: 'item_bash_2',
        kind: 'approval',
        tool: 'Bash',
        summary: 'echo hi',
        options: [
          { id: 'allow', label: 'Allow' },
          { id: 'deny', label: 'Deny' }
        ],
        raisedBy: 'conversation'
      }
    })
    await vi.waitFor(() =>
      expect(
        server.ops.filter((op) => op.kind === 'send' && op.content?.includes('Approve Bash'))
      ).toHaveLength(2)
    )
    const secondCard = server.ops.filter(
      (op) => op.kind === 'send' && op.content?.includes('Approve Bash')
    )[1]!
    await server.pushEvent(APP_PIP, 'card.action.trigger', {
      operator: { open_id: 'ou_owner_named' },
      action: {
        tag: 'button',
        value: { action: 'answer', promptId: 'item_bash_2', optionId: 'deny' }
      },
      context: { open_message_id: secondCard.messageId, open_chat_id: 'oc_dm_named' }
    })
    await vi.waitFor(() =>
      expect(
        server.ops.some((op) => op.kind === 'patch' && op.messageId === secondCard.messageId)
      ).toBe(true)
    )
    const secondPatched = server.ops.find(
      (op) => op.kind === 'patch' && op.messageId === secondCard.messageId
    )!
    expect(secondPatched.content).not.toContain('ou_owner_named')
    expect(secondPatched.content).toContain('Answered by Maya Lin: **Deny**')

    // If posting an interactive prompt card fails, log a warning and fall back to a short text prompt.
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const origSend = LarkRestClient.prototype.sendMessage
    vi.spyOn(LarkRestClient.prototype, 'sendMessage').mockImplementation(async function (
      this: LarkRestClient,
      input
    ) {
      if (input.msgType === 'interactive') {
        throw new Error('card_payload_rejected')
      }
      return origSend.call(this, input)
    })
    emit({
      kind: 'prompt',
      conversation: { source: 'lark', externalId: pipExternalId },
      worktreeId: 'ws-pip',
      paneKey: 'pane:2',
      prompt: {
        promptId: 'item_bash_fallback',
        kind: 'approval',
        tool: 'Bash',
        summary: 'echo fallback',
        options: [{ id: 'allow', label: 'Allow' }],
        raisedBy: 'conversation'
      }
    })
    await vi.waitFor(() =>
      expect(
        server.ops.some(
          (op) =>
            op.kind === 'send' &&
            op.msgType === 'text' &&
            op.content?.includes('Approve Bash: please approve or deny in Orca.')
        )
      ).toBe(true)
    )
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('failed to post prompt card'),
      expect.objectContaining({ appId: APP_PIP, promptId: 'item_bash_fallback' })
    )
  })
})
