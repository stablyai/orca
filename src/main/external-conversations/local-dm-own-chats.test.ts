import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address-test-fixture'
import { runtimeLarkOwnerDmChats } from '../runtime/integrations/lark-owner-dm-chats'
import type { Bot } from '../../shared/bot-types'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { makeTestBot } from '../bots/core/bot.test-fixture'
import { FakeLarkServer } from '../lark/__tests__/fake-lark-server'
import { LarkCredentialStore } from '../lark/lark-credential-store'
import { LarkHostService } from '../lark/lark-host-service'
import { larkConversationExternalId } from '../lark/lark-message-text'
import { LarkRestClient } from '../lark/lark-rest-client'
import { LarkStateStore } from '../lark/lark-state-store'
import '../runtime/orchestration/db/contract-constants'
import '../runtime/orchestration/db/dispatch-row-writer'
import '../runtime/orchestration/db/messages/mailbox-routing-page'
import { findLink } from './external-conversation-links'

import { createRealSeamHarness, HOME_CHAT_ID } from './local-dm-own-chats.test-fixture'

const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')
const FOLDER_ID = 'folder-scout'
const WORKTREE_ID = folderWorkspaceKey(FOLDER_ID)
const LARK_APP_ID = 'cli_a1b2c3d4e5f69901'

const scoutBot = (members: Bot['members'] = []) =>
  makeTestBot({ id: 'bot-scout', name: 'Scout', folderWorkspaceId: FOLDER_ID, members })

describe('Local connectors: own DM chats, bot-chat migration, and worker reports', () => {
  let previousSecretStore: PropertyDescriptor | undefined
  const cleanups: (() => void | Promise<void>)[] = []

  beforeEach(() => {
    previousSecretStore = Object.getOwnPropertyDescriptor(globalThis, SECRET_STORE_SLOT)
    const unused = (): never => {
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
    vi.restoreAllMocks()
    for (const cleanup of cleanups.splice(0).toReversed()) {
      await cleanup()
    }
    Object.defineProperty(
      globalThis,
      SECRET_STORE_SLOT,
      previousSecretStore ?? { value: undefined, writable: true, configurable: true }
    )
  })

  const larkApp = {
    appId: LARK_APP_ID,
    appSecret: 'sec_dm_own_01',
    botOpenId: 'ou_bot_scout',
    botName: 'Scout'
  }
  it('Lark owner selection reuses real local sessions, fences changes and pairing, and keeps private desktop turns off the wire', async () => {
    const bot = scoutBot([
      { id: 'ou_member_daniel', name: 'Daniel', source: 'lark', workspaceId: LARK_APP_ID }
    ])
    bot.chatSessionId = HOME_CHAT_ID
    bot.larkApps = [{ appId: LARK_APP_ID, region: 'lark', ownerOpenId: 'ou_owner_maya' }]
    let active: LarkHostService | null = null
    const h = createRealSeamHarness(bot, () => active?.repliesFilled())
    cleanups.push(() => h.close(), h.installChatHost())
    const selected = testOrcaSessionId('00000040')
    const nextHome = testOrcaSessionId('00000041')
    const member = testOrcaSessionId('00000042')
    const foreign = testOrcaSessionId('00000043')
    const closed = testOrcaSessionId('00000044')
    const worker = testOrcaSessionId('00000045')
    const conflict = testOrcaSessionId('00000046')
    h.addOwnerChat(selected)
    h.addOwnerChat(nextHome)
    h.addOwnerChat(foreign, 'folder:another-bot')
    h.addMemberChat(member)
    h.addOwnerChat(closed)
    h.retire(closed)
    h.addOwnerChat(worker)
    const db = h.ownerDmRuntime.parts.orchestration.getExistingOrchestrationDb()
    const run = db.runs.createRun({
      objective: 'Worker fixture',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: HOME_CHAT_ID
    })
    const task = db.tasks.createTask({ runId: run.id, spec: 'Worker fixture' })
    db.dispatches.createDispatchContext({
      taskId: task.id,
      assigneeHandle: `orca_session_id:${worker}`,
      processIncarnation: `structured:${worker}`,
      creator: { kind: 'session', orcaSessionId: HOME_CHAT_ID },
      maxDepth: 2
    })
    h.addOwnerChat(conflict)
    h.seam.linkChat(
      { source: 'lark', externalId: 'other-app:oc_other_tenant' },
      {
        sessionId: conflict,
        worktreeId: WORKTREE_ID,
        agent: bot.agent,
        bot: { kind: 'bot', botId: 'other-bot' }
      }
    )
    const server = new FakeLarkServer()
    server.registerApp(larkApp)
    await server.start()
    cleanups.push(() => server.close())
    const credStore = new LarkCredentialStore(join(h.dir, 'lark-apps.enc'))
    await credStore.saveApp({
      ...larkApp,
      region: 'lark',
      botId: bot.id,
      ownerOpenId: 'ou_owner_maya'
    })
    const statePath = join(h.dir, 'lark-state.json')
    let state = new LarkStateStore(statePath)
    const start = async () => {
      active = new LarkHostService({
        userDataPath: h.dir,
        getBots: () => [bot],
        seam: () => h.seam,
        host: () => h.host,
        ownerDmChats: runtimeLarkOwnerDmChats(h.ownerDmRuntime),
        credentialStore: credStore,
        stateStore: state,
        replyJournal: () => h.replyJournal,
        isEnabled: () => true,
        domainOverride: server.baseUrl,
        now: h.getNow
      })
      await active.start()
      await server.waitForClient(LARK_APP_ID)
      return active
    }
    let svc = await start()
    cleanups.push(() => active?.stop())
    const push = (id: string, sender = 'ou_owner_maya', threadId?: string) =>
      server.pushEvent(LARK_APP_ID, 'im.message.receive_v1', {
        sender: { sender_id: { open_id: sender }, sender_type: 'user' },
        message: {
          message_id: id,
          chat_id: sender === 'ou_owner_maya' ? 'oc_owner' : 'oc_member',
          chat_type: 'p2p',
          message_type: 'text',
          content: JSON.stringify({ text: id }),
          ...(threadId ? { thread_id: threadId, root_id: 'om_topic_root' } : {})
        }
      })
    const hasReply = (text: string) => server.ops.some((op) => op.content?.includes(text))
    const selectedRequests = () =>
      h
        .messages(selected)
        .filter(
          (item) =>
            item.body.kind === 'message' &&
            item.body.connectorDelivery?.account === `lark-owner-dm:${LARK_APP_ID}`
        )
    expect((await svc.ownerDmSettings(bot.id, LARK_APP_ID)).selection).toEqual({
      mode: 'independent'
    })
    await push('om_independent')
    await vi.waitFor(() =>
      expect(
        h.seam.linkedChat({ source: 'lark', externalId: `${LARK_APP_ID}:oc_owner` })?.sessionId
      ).toBe(testOrcaSessionId('00000001'))
    )
    h.finishLatestInboundTurn(testOrcaSessionId('00000001'), 'independent reply')
    await vi.waitFor(() => expect(hasReply('independent reply')).toBe(true))

    const settings = await svc.ownerDmSettings(bot.id, LARK_APP_ID, { mode: 'home' })
    expect(settings.sessions.map((s) => s.sessionId)).toContain(selected)
    for (const id of [member, foreign, closed, worker, conflict, testOrcaSessionId('00000999')]) {
      expect(settings.sessions.map((s) => s.sessionId)).not.toContain(id)
      await expect(
        svc.ownerDmSettings(bot.id, LARK_APP_ID, { mode: 'session', sessionId: id })
      ).rejects.toThrow('owner_dm_target_unavailable')
    }
    await expect(svc.ownerDmSettings('other-bot', LARK_APP_ID, { mode: 'home' })).rejects.toThrow(
      'owner_dm_pairing_required'
    )
    await push('om_home')
    await vi.waitFor(() => expect(h.messages(HOME_CHAT_ID)).toHaveLength(1))
    h.finishLatestInboundTurn(HOME_CHAT_ID, 'home reply')
    await vi.waitFor(() => expect(hasReply('home reply')).toBe(true))
    h.runWorkerReportTurn(HOME_CHAT_ID, 'home worker report')
    await vi.waitFor(() => expect(hasReply('home worker report')).toBe(true))
    h.runOrcaTypedTurn(HOME_CHAT_ID, 'desktop private request', 'desktop private answer')
    bot.chatSessionId = nextHome
    await push('om_new_home')
    await vi.waitFor(() => expect(h.messages(nextHome)).toHaveLength(1))
    h.finishLatestInboundTurn(nextHome, 'new home reply')
    await vi.waitFor(() => expect(hasReply('new home reply')).toBe(true))
    expect(hasReply('desktop private answer')).toBe(false)

    await svc.ownerDmSettings(bot.id, LARK_APP_ID, { mode: 'session', sessionId: selected })
    await push('om_selected')
    await vi.waitFor(() => expect(selectedRequests()).toHaveLength(1))
    h.finishLatestInboundTurn(selected, 'selected original before quote')
    await vi.waitFor(() => expect(hasReply('selected original before quote')).toBe(true))
    await server.pushEvent(LARK_APP_ID, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_owner_maya' }, sender_type: 'user' },
      message: {
        message_id: 'om_quoted_owner',
        chat_id: 'oc_owner',
        chat_type: 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text: 'continue with this quote' }),
        root_id: 'om_selected',
        parent_id: 'om_selected'
      }
    })
    await vi.waitFor(() => expect(selectedRequests()).toHaveLength(2))
    const selectedExternalId = h.seam.linkForSession(selected)!.externalId
    const forged = await svc.router.handleCardAction({
      appId: LARK_APP_ID,
      operatorOpenId: 'ou_member_daniel',
      openMessageId: 'om_forged',
      openChatId: 'oc_member',
      actionValue: { action: 'stop', externalId: selectedExternalId }
    })
    expect(forged.toast?.content).toBe('This private conversation is no longer available to you.')
    await svc.ownerDmSettings(bot.id, LARK_APP_ID, { mode: 'home' })
    h.finishLatestInboundTurn(selected, 'reply accepted before switch')
    await vi.waitFor(() => expect(hasReply('reply accepted before switch')).toBe(true))
    h.runWorkerReportTurn(selected, 'worker result after selection switch')
    await vi.waitFor(() => expect(hasReply('worker result after selection switch')).toBe(true))
    await push('om_selected')
    await push('om_member', 'ou_member_daniel')
    await vi.waitFor(() =>
      expect(
        h.seam.linkedChat({ source: 'lark', externalId: `${LARK_APP_ID}:oc_member` })?.sessionId
      ).toBe(testOrcaSessionId('00000002'))
    )
    expect(selectedRequests()).toHaveLength(2)
    await push('om_topic', 'ou_owner_maya', 'omt_explicit')
    await vi.waitFor(() =>
      expect(
        h.seam.linkedChat({ source: 'lark', externalId: `${LARK_APP_ID}:omt_explicit` })?.sessionId
      ).toBe(testOrcaSessionId('00000003'))
    )

    const entered = Promise.withResolvers<void>()
    const gate = Promise.withResolvers<void>()
    h.setAdmissionGate(async () => {
      entered.resolve()
      await gate.promise
    })
    await push('om_in_flight')
    await entered.promise
    await svc.ownerDmSettings(bot.id, LARK_APP_ID, { mode: 'independent' })
    gate.resolve()
    h.setAdmissionGate()
    await vi.waitFor(() =>
      expect(hasReply('selection changed or its chat is unavailable')).toBe(true)
    )
    expect(h.messages(nextHome)).toHaveLength(1)
    await push('om_back_independent')
    await vi.waitFor(() => expect(h.messages(testOrcaSessionId('00000001'))).toHaveLength(2))
    expect(selectedRequests()).toHaveLength(2)

    await svc.ownerDmSettings(bot.id, LARK_APP_ID, { mode: 'session', sessionId: selected })
    const offline = vi
      .spyOn(LarkRestClient.prototype, 'sendMessage')
      .mockRejectedValue(new Error('offline_selected_reply'))
    h.runWorkerReportTurn(selected, 'selected worker across restart')
    await h.waitOwed(`lark-owner-dm:${LARK_APP_ID}`, 'selected worker across restart')
    await svc.bridge.drainReplies()
    expect(hasReply('selected worker across restart')).toBe(false)
    svc.stop()
    await state.flush()
    offline.mockRestore()
    h.reopenJournal()
    state = new LarkStateStore(statePath)
    svc = await start()
    await vi.waitFor(() => expect(hasReply('selected worker across restart')).toBe(true))
    expect((await svc.ownerDmSettings(bot.id, LARK_APP_ID)).selection).toEqual({
      mode: 'session',
      sessionId: selected
    })
    h.runOrcaTypedTurn(selected, 'private desktop task', 'private desktop result')
    h.setBusy(selected, true)
    await push('om_busy_local')
    await vi.waitFor(() =>
      expect(
        server.ops.filter((op) =>
          op.content?.includes('selection changed or its chat is unavailable')
        ).length
      ).toBe(2)
    )
    expect(selectedRequests()).toHaveLength(2)
    h.setBusy(selected, false)
    await push('om_after_restart')
    await vi.waitFor(() => expect(selectedRequests()).toHaveLength(3))
    h.finishLatestInboundTurn(selected, 'selected after restart')
    await vi.waitFor(() => expect(hasReply('selected after restart')).toBe(true))
    h.retire(selected)
    await push('om_target_closed')
    await vi.waitFor(() =>
      expect(
        server.ops.filter((op) =>
          op.content?.includes('selection changed or its chat is unavailable')
        ).length
      ).toBe(3)
    )
    expect(selectedRequests()).toHaveLength(3)
    const revokeOffline = vi
      .spyOn(LarkRestClient.prototype, 'sendMessage')
      .mockRejectedValue(new Error('offline_revoked_reply'))
    h.runWorkerReportTurn(selected, 'revoked pending report')
    await h.waitOwed(`lark-owner-dm:${LARK_APP_ID}`, 'revoked pending report')
    await svc.bridge.drainReplies()
    const before = (await credStore.getApp(LARK_APP_ID))!
    await svc.updateAppMetadata(LARK_APP_ID, { ownerOpenId: undefined })
    expect((await credStore.getApp(LARK_APP_ID))!.installationId).toBe(before.installationId)
    expect((await credStore.getApp(LARK_APP_ID))!.ownerDmBindingId).not.toBe(
      before.ownerDmBindingId
    )
    expect((await credStore.getApp(LARK_APP_ID))!.ownerDmSelection).toBeUndefined()
    revokeOffline.mockRestore()
    h.runWorkerReportTurn(selected, 'revoked owner report')
    await svc.bridge.drainReplies()
    expect(hasReply('revoked owner report')).toBe(false)
    expect(hasReply('revoked pending report')).toBe(false)
    const memberSession = testOrcaSessionId('00000002')
    h.finishLatestInboundTurn(memberSession, 'member reply survives owner unpair')
    await vi.waitFor(() => expect(hasReply('member reply survives owner unpair')).toBe(true))
    expect(hasReply('desktop private answer')).toBe(false)
    expect(hasReply('private desktop result')).toBe(false)
  })

  it('routes the first owner DM after fresh service and connection recreation for selected, current Home, and independent modes', async () => {
    const bot = scoutBot()
    bot.chatSessionId = HOME_CHAT_ID
    bot.larkApps = [{ appId: LARK_APP_ID, region: 'lark', ownerOpenId: 'ou_owner_maya' }]
    let active: LarkHostService | null = null
    const h = createRealSeamHarness(bot, () => active?.repliesFilled())
    cleanups.push(() => h.close(), h.installChatHost())
    const selected = testOrcaSessionId('00000060')
    const currentHome = testOrcaSessionId('00000061')
    const independent = testOrcaSessionId('00000001')
    const privateTopic = testOrcaSessionId('00000002')
    h.addOwnerChat(selected)
    h.addOwnerChat(currentHome)
    const server = new FakeLarkServer()
    server.registerApp(larkApp)
    await server.start()
    cleanups.push(() => server.close())
    const credentialPath = join(h.dir, 'lark-apps.enc')
    const statePath = join(h.dir, 'lark-state.json')
    await new LarkCredentialStore(credentialPath).saveApp({
      ...larkApp,
      region: 'lark',
      botId: bot.id,
      ownerOpenId: 'ou_owner_maya'
    })
    let state = new LarkStateStore(statePath)
    const restart = async () => {
      active?.stop()
      await state.flush()
      h.reopenJournal()
      state = new LarkStateStore(statePath)
      const service = new LarkHostService({
        userDataPath: h.dir,
        getBots: () => [bot],
        seam: () => h.seam,
        host: () => h.host,
        ownerDmChats: runtimeLarkOwnerDmChats(h.ownerDmRuntime),
        credentialStore: new LarkCredentialStore(credentialPath),
        stateStore: state,
        replyJournal: () => h.replyJournal,
        isEnabled: () => true,
        domainOverride: server.baseUrl,
        now: h.getNow
      })
      active = service
      await service.start()
      await server.waitForClient(LARK_APP_ID)
      await vi.waitFor(() =>
        expect(service.wsManager.getConnectionState(LARK_APP_ID)).toBe('connected')
      )
      return service
    }
    cleanups.push(() => active?.stop())
    const push = (messageId: string, topic = false) =>
      server.pushEvent(LARK_APP_ID, 'im.message.receive_v1', {
        sender: { sender_id: { open_id: 'ou_owner_maya' }, sender_type: 'user' },
        message: {
          message_id: messageId,
          chat_id: 'oc_owner',
          chat_type: 'p2p',
          message_type: 'text',
          content: JSON.stringify({ text: messageId }),
          ...(topic
            ? { thread_id: 'omt_owner_persistent_topic', root_id: 'om_owner_topic_root' }
            : {})
        }
      })
    const received = (sessionId: string, messageId: string) =>
      h
        .messages(sessionId)
        .some(
          (item) =>
            item.body.kind === 'message' && item.body.connectorDelivery?.deliveryId === messageId
        )
    const finish = async (sessionId: string, reply: string) => {
      h.finishLatestInboundTurn(sessionId, reply)
      await vi.waitFor(() =>
        expect(server.ops.some((op) => op.content?.includes(reply))).toBe(true)
      )
    }
    let service = await restart()
    await push('om_original_independent')
    await vi.waitFor(() => expect(received(independent, 'om_original_independent')).toBe(true))
    await finish(independent, 'original independent reply')

    await service.ownerDmSettings(bot.id, LARK_APP_ID, { mode: 'session', sessionId: selected })
    service = await restart()
    await push('om_selected_first_after_recreation')
    await vi.waitFor(() =>
      expect(received(selected, 'om_selected_first_after_recreation')).toBe(true)
    )
    expect(received(independent, 'om_selected_first_after_recreation')).toBe(false)
    expect(received(HOME_CHAT_ID, 'om_selected_first_after_recreation')).toBe(false)
    await finish(selected, 'selected first reply after recreation')
    await push('om_selected_topic', true)
    await vi.waitFor(() => expect(received(privateTopic, 'om_selected_topic')).toBe(true))
    expect(received(selected, 'om_selected_topic')).toBe(false)
    await finish(privateTopic, 'selected mode private topic reply')

    await service.ownerDmSettings(bot.id, LARK_APP_ID, { mode: 'home' })
    bot.chatSessionId = currentHome
    service = await restart()
    await push('om_home_first_after_recreation')
    await vi.waitFor(() =>
      expect(received(currentHome, 'om_home_first_after_recreation')).toBe(true)
    )
    expect(received(HOME_CHAT_ID, 'om_home_first_after_recreation')).toBe(false)
    expect(received(selected, 'om_home_first_after_recreation')).toBe(false)
    await finish(currentHome, 'current Home first reply after recreation')
    await push('om_home_topic', true)
    await vi.waitFor(() => expect(received(privateTopic, 'om_home_topic')).toBe(true))
    expect(received(currentHome, 'om_home_topic')).toBe(false)
    await finish(privateTopic, 'Home mode private topic reply')

    await service.ownerDmSettings(bot.id, LARK_APP_ID, { mode: 'independent' })
    await restart()
    await push('om_independent_first_after_recreation')
    await vi.waitFor(() =>
      expect(received(independent, 'om_independent_first_after_recreation')).toBe(true)
    )
    expect(received(selected, 'om_independent_first_after_recreation')).toBe(false)
    expect(received(currentHome, 'om_independent_first_after_recreation')).toBe(false)
    await finish(independent, 'independent first reply after recreation')
    await push('om_independent_topic', true)
    await vi.waitFor(() => expect(received(privateTopic, 'om_independent_topic')).toBe(true))
    expect(received(independent, 'om_independent_topic')).toBe(false)
    await finish(privateTopic, 'independent mode private topic reply')
  })

  it('Lark: migrates bot-chat DM, isolates two DM people, delivers DM & group worker reports across restart, and never posts Orca-typed turns', async () => {
    const bot = scoutBot([
      { id: 'ou_member_daniel', name: 'Daniel Cho', source: 'lark', workspaceId: LARK_APP_ID }
    ])
    let activeService: LarkHostService | null = null
    const h = createRealSeamHarness(bot, () => activeService?.repliesFilled())
    cleanups.push(() => h.close())

    const server = new FakeLarkServer()
    server.registerApp(larkApp)
    await server.start()
    cleanups.push(() => server.close())

    const ownerExtId = larkConversationExternalId(LARK_APP_ID, 'oc_dm_maya')
    const teammateExtId = larkConversationExternalId(LARK_APP_ID, 'oc_dm_daniel')
    h.seedLegacyBotChatLink('lark', ownerExtId)

    const credStore = new LarkCredentialStore(join(h.dir, 'lark-apps.enc'))
    const statePath = join(h.dir, 'lark-state.json')
    let stateStore = new LarkStateStore(statePath)
    await credStore.saveApp({
      ...larkApp,
      region: 'lark',
      botId: bot.id,
      ownerOpenId: 'ou_owner_maya'
    })
    cleanups.push(() => activeService?.stop())
    const startService = async (store: LarkStateStore) => {
      stateStore = store
      const svc = new LarkHostService({
        userDataPath: h.dir,
        getBots: () => [bot],
        seam: () => h.seam,
        host: () => h.host,
        replyJournal: () => h.replyJournal,
        credentialStore: credStore,
        stateStore: store,
        isEnabled: () => true,
        domainOverride: server.baseUrl,
        now: () => h.getNow(),
        outboxRetryBaseMs: 25
      })
      activeService = svc
      await svc.start()
      await server.waitForClient(LARK_APP_ID)
      return svc
    }
    const service = await startService(stateStore)

    const linkOf = (externalId: string) => findLink(h.store, { source: 'lark', externalId })?.link
    const pushDm = (openId: string, chatId: string, messageId: string, text: string) =>
      server.pushEvent(LARK_APP_ID, 'im.message.receive_v1', {
        sender: { sender_id: { open_id: openId }, sender_type: 'user' },
        message: {
          message_id: messageId,
          chat_id: chatId,
          chat_type: 'p2p',
          message_type: 'text',
          content: JSON.stringify({ text })
        }
      })
    const targetOf = (op: (typeof server.ops)[number]) =>
      op.targetId ??
      server.ops.find(
        (o) => o.kind !== 'patch' && o.kind !== 'delete' && o.messageId === op.messageId
      )?.targetId
    const countSent = (targetId: string, text: string) =>
      server.ops.filter((op) => targetOf(op) === targetId && op.content?.includes(text)).length

    // 1) Owner DM bound to legacy bot-chat + teammate DM at once -> each gets its own bot chat, not Home Chat.
    await Promise.all([
      pushDm('ou_owner_maya', 'oc_dm_maya', 'om_maya_1', 'start owner worker'),
      pushDm('ou_member_daniel', 'oc_dm_daniel', 'om_daniel_1', 'teammate question')
    ])

    await vi.waitFor(() => {
      expect(linkOf(ownerExtId)?.bot?.kind).toBe('bot')
      expect(linkOf(teammateExtId)?.bot?.kind).toBe('bot')
    })
    const ownerSession = linkOf(ownerExtId)!.sessionId
    const teammateSession = linkOf(teammateExtId)!.sessionId
    expect(new Set([HOME_CHAT_ID, ownerSession, teammateSession]).size).toBe(3)

    h.finishLatestInboundTurn(ownerSession, 'Owner initial reply')
    h.finishLatestInboundTurn(teammateSession, 'Teammate initial reply')
    await vi.waitFor(() => {
      expect(countSent('oc_dm_maya', 'Owner initial reply')).toBe(1)
      expect(countSent('oc_dm_daniel', 'Teammate initial reply')).toBe(1)
    })
    expect(countSent('oc_dm_maya', 'Teammate initial reply')).toBe(0)

    // 2) Worker report after DM turn ended reaches the DM once; Orca-typed turn does NOT post.
    h.runWorkerReportTurn(ownerSession, 'Worker finished DM check')
    await vi.waitFor(() => expect(countSent('oc_dm_maya', 'Worker finished DM check')).toBe(1))
    h.runOrcaTypedTurn(ownerSession, 'local note in Orca', 'Private Orca answer')
    await server.pushEvent(LARK_APP_ID, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_owner_maya' }, sender_type: 'user' },
      message: {
        message_id: 'om_grp_root',
        chat_id: 'oc_grp_eng',
        chat_type: 'group',
        message_type: 'text',
        content: JSON.stringify({ text: '@_user_1 kick off group worker' }),
        mentions: [{ key: '@_user_1', id: { open_id: 'ou_bot_scout' }, name: 'Scout' }]
      }
    })
    await vi.waitFor(() => expect(stateStore.listThreadsForApp(LARK_APP_ID)).toHaveLength(1))
    const groupExtId = larkConversationExternalId(
      LARK_APP_ID,
      stateStore.listThreadsForApp(LARK_APP_ID)[0]!.threadId
    )
    await vi.waitFor(() => expect(linkOf(groupExtId)).toBeDefined())
    const groupSession = linkOf(groupExtId)!.sessionId
    h.finishLatestInboundTurn(groupSession, 'Group worker started')
    await vi.waitFor(() => expect(countSent('om_grp_root', 'Group worker started')).toBe(1))
    h.runWorkerReportTurn(groupSession, 'Group worker report done')
    await vi.waitFor(() => expect(countSent('om_grp_root', 'Group worker report done')).toBe(1))
    expect(server.ops.some((op) => op.content?.includes('Private Orca answer'))).toBe(false)

    // 3) Restart between report turn end and delivery: send fails -> stop -> reopen state & journal -> delivers once.
    const sendSpy = vi
      .spyOn(LarkRestClient.prototype, 'sendMessage')
      .mockRejectedValue(new Error('offline_before_restart'))
    h.runWorkerReportTurn(ownerSession, 'Report across Lark restart')
    await h.waitOwed(`lark:${LARK_APP_ID}`, 'Report across Lark restart')
    await vi.waitFor(() =>
      expect(
        sendSpy.mock.calls.some((a) => JSON.stringify(a[0]).includes('Report across Lark restart'))
      ).toBe(true)
    )
    expect(countSent('oc_dm_maya', 'Report across Lark restart')).toBe(0)
    service.stop()
    await stateStore.flush()
    sendSpy.mockRestore()
    h.reopenJournal()
    await startService(new LarkStateStore(statePath))
    await vi.waitFor(() => expect(countSent('oc_dm_maya', 'Report across Lark restart')).toBe(1))
  })
})
