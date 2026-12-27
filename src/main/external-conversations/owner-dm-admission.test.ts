import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import type { ExternalConversationLink } from '#shared/connectors/external-conversation-link'
import { botConversations } from '../bots/chats/bot-conversations'
import { FakeLarkServer } from '../lark/__tests__/fake-lark-server'
import { LarkCredentialStore } from '../lark/lark-credential-store'
import { LarkHostService } from '../lark/lark-host-service'
import { larkConversationExternalId } from '../lark/lark-message-text'
import { larkOwnerDmContainer } from '../lark/lark-owner-dm-key'
import { LarkStateStore } from '../lark/lark-state-store'
import { createQueuedMessageTestRig } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import '../runtime/orchestration/db/contract-constants'
import '../runtime/orchestration/db/dispatch-row-writer'
import '../runtime/orchestration/db/messages/mailbox-routing-page'
import { DeliveryReceipts } from './external-conversation-delivery-receipts'
import type { ExternalConversationHost } from './external-conversation-host'
import type { ExternalConversationLinkStore } from './external-conversation-links'
import { ExternalConversationSeam } from './external-conversation-seam'
import { HOME_CHAT_ID } from './local-dm-own-chats.test-fixture'

import {
  FOLDER_ID,
  WORKTREE_ID,
  LARK_APP_ID,
  OWNER_OPEN_ID,
  BOT_OPEN_ID,
  makeScoutBot,
  ownerDmRegressionContext
} from './owner-dm-regression.test-fixture'

describe('owner DM pairing and reply integrity', () => {
  const { cleanups, makeTempDir } = ownerDmRegressionContext()
  it('refuses a precommit target change through the real native host and releases the receipt', async () => {
    const selected = testOrcaSessionId('00000101')
    const bot = makeScoutBot()
    bot.chatSessionId = HOME_CHAT_ID
    bot.larkApps = [{ appId: LARK_APP_ID, region: 'lark', ownerOpenId: OWNER_OPEN_ID }]

    const rig = await createQueuedMessageTestRig({
      sessionId: selected,
      agent: 'claude',
      location: {
        executionHostId: 'local',
        wslDistro: null,
        workspaceId: WORKTREE_ID,
        workspaceKind: 'folder'
      }
    })
    cleanups.push(() => rig.dispose())
    const realWorktreeId = rig.host.deps.store.getConversation(selected)!.location.workspaceId
    const realDir = makeTempDir('item1-real-')

    let folderRecord: { id: string; externalConversations?: ExternalConversationLink[] } = {
      id: FOLDER_ID,
      externalConversations: []
    }
    const linkStore: ExternalConversationLinkStore = {
      getWorktreeMeta: () => undefined,
      setWorktreeMeta: () => {},
      getRepos: () => [],
      getAllWorktreeMeta: () => ({}),
      getFolderWorkspaces: () => [folderRecord],
      getFolderWorkspace: (id) => (id === FOLDER_ID ? folderRecord : undefined),
      updateFolderWorkspace: (id, patch) => {
        folderRecord = id === FOLDER_ID ? { ...folderRecord, ...patch } : folderRecord
      }
    }
    const orchDb = new OrchestrationDb(':memory:')
    cleanups.push(() => orchDb.close())
    const receipts = new DeliveryReceipts(() => orchDb)
    const seam = new ExternalConversationSeam({
      store: linkStore,
      receipts,
      onWorkspaceRemoved: () => () => {},
      readHookRow: () => null,
      onAgentPaneChange: () => () => {}
    })
    cleanups.push(() => seam.dispose('connectors_disabled'))
    const bots = botConversations({
      bots: { enabled: () => true, list: () => [bot] },
      ensureChat: async () => HOME_CHAT_ID,
      startSession: async () => selected,
      botWork: { pullRequests: async () => [] },
      launchOptions: () => ({})
    })
    const realHost: ExternalConversationHost = {
      bots,
      chat: {
        current: () => rig.host,
        ensure: async () => rig.host,
        onChanged: () => () => {}
      }
    }
    const server = new FakeLarkServer()
    server.registerApp({
      appId: LARK_APP_ID,
      appSecret: 'sec_item1',
      botOpenId: BOT_OPEN_ID,
      botName: 'ReproScout'
    })
    await server.start()
    cleanups.push(() => server.close())

    const credStore = new LarkCredentialStore(join(realDir, 'apps.enc'))
    await credStore.saveApp({
      appId: LARK_APP_ID,
      appSecret: 'sec_item1',
      region: 'lark',
      botId: bot.id,
      ownerOpenId: OWNER_OPEN_ID,
      botOpenId: BOT_OPEN_ID,
      botName: 'ReproScout'
    })
    const stateStore = new LarkStateStore(join(realDir, 'lark-state.json'))
    const ownerDmChats = {
      list: () => [{ sessionId: selected, title: 'Selected Local Chat' }],
      resolve: (_botId: string, sel: { mode: 'home' } | { mode: 'session'; sessionId: string }) =>
        sel.mode === 'session' && sel.sessionId === selected
          ? {
              worktreeId: realWorktreeId,
              sessionId: selected,
              agent: 'claude' as const,
              bot: { kind: 'bot' as const, botId: bot.id }
            }
          : null
    }
    const svc = new LarkHostService({
      userDataPath: realDir,
      getBots: () => [bot],
      seam: () => seam,
      host: () => realHost,
      ownerDmChats,
      credentialStore: credStore,
      stateStore,
      isEnabled: () => true,
      domainOverride: server.baseUrl
    })
    await svc.start()
    cleanups.push(() => svc.stop())
    await server.waitForClient(LARK_APP_ID)
    await svc.ownerDmSettings(bot.id, LARK_APP_ID, { mode: 'session', sessionId: selected })

    const appBefore = (await credStore.getApp(LARK_APP_ID))!
    const expectedOwnerExtId = larkConversationExternalId(
      LARK_APP_ID,
      larkOwnerDmContainer({
        pairingId: appBefore.ownerDmBindingId ?? appBefore.installationId!,
        installationId: appBefore.installationId!,
        ownerOpenId: OWNER_OPEN_ID,
        chatId: 'oc_owner_item1',
        sessionId: selected
      })
    )

    const session = await rig.host.conversation(selected)
    const origHostSend = rig.host.send
    let hostSendRejectedWith: unknown = null
    let hostSendReturned: unknown = null
    let beforeRunRan = false
    let admittingRan = false
    let flippedBetweenBeforeRunAndAdmitting = false

    const origJournalWrite = session.journal.write.bind(session.journal)
    const writeSpy = vi.spyOn(session.journal, 'write').mockImplementation(async (op, prepare) => {
      if (op.kind === 'send-admission' && !flippedBetweenBeforeRunAndAdmitting) {
        flippedBetweenBeforeRunAndAdmitting = true
        await svc.ownerDmSettings(bot.id, LARK_APP_ID, { mode: 'independent' })
      }
      return origJournalWrite(op, prepare)
    })

    const sendSpy = vi.spyOn(rig.host, 'send').mockImplementation(async (caller, params) => {
      const wrappedParams = {
        ...params,
        beforeRun: params.beforeRun
          ? () => {
              beforeRunRan = true
              return params.beforeRun!()
            }
          : undefined,
        admitting: params.admitting
          ? () => {
              admittingRan = true
              return params.admitting!()
            }
          : undefined
      }
      try {
        const res = await origHostSend(caller, wrappedParams)
        hostSendReturned = res
        return res
      } catch (err) {
        hostSendRejectedWith = err
        throw err
      }
    })

    let firstDelivery: unknown = null
    const origSendExisting = seam.sendToExistingChat.bind(seam)
    vi.spyOn(seam, 'sendToExistingChat').mockImplementation(async (...args) => {
      const res = await origSendExisting(...args)
      if (!firstDelivery) {
        firstDelivery = res
      }
      return res
    })

    await server.pushEvent(LARK_APP_ID, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: OWNER_OPEN_ID }, sender_type: 'user' },
      message: {
        message_id: 'om_item1_real_race',
        chat_id: 'oc_owner_item1',
        chat_type: 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text: 'hello during target switch' })
      }
    })

    await vi.waitFor(() => expect(firstDelivery).not.toBeNull())

    await vi.waitFor(() =>
      expect(
        server.ops.some((op) =>
          op.content?.includes('selection changed or its chat is unavailable')
        )
      ).toBe(true)
    )
    const key = { source: 'lark' as const, externalId: expectedOwnerExtId }
    const recordedReceipt = await receipts.recorded(key, 'om_item1_real_race')
    const unavailableNotices = server.ops.filter((op) =>
      op.content?.includes('selection changed or its chat is unavailable')
    )
    const hist = await rig.host.history({ sessionId: selected, direction: 'tail' })
    const submissionsInJournal = hist.ok ? (hist.page.submissions ?? []) : []
    const itemsInJournal = hist.ok ? (hist.page.items ?? []) : []
    const linkedAfterUnknown = seam.linkedChat(key)

    const replayDelivery = await seam.sendToExistingChat(
      realHost,
      key,
      'om_item1_real_race',
      ownerDmChats.resolve(bot.id, { mode: 'session', sessionId: selected })!,
      { text: 'hello during target switch', validate: () => false }
    )

    console.log(
      'EVIDENCE_ITEM_1A_REAL_HOST',
      JSON.stringify({
        beforeRunRan,
        flippedBetweenBeforeRunAndAdmitting,
        admittingRan,
        hostSendReturned,
        hostSendRejectedWith:
          hostSendRejectedWith instanceof Error
            ? hostSendRejectedWith.message
            : hostSendRejectedWith,
        firstDelivery,
        recordedReceipt,
        replayDelivery,
        unavailableNoticeCount: unavailableNotices.length,
        submissionsWrittenToJournal: submissionsInJournal.length,
        itemsWrittenToJournal: itemsInJournal.length,
        linkedAfterUnknown: linkedAfterUnknown?.sessionId ?? null
      })
    )

    expect(beforeRunRan).toBe(true)
    expect(flippedBetweenBeforeRunAndAdmitting).toBe(true)
    expect(admittingRan).toBe(true)
    expect(hostSendReturned).toBeNull()
    expect(hostSendRejectedWith).toBeInstanceOf(Error)
    expect(hostSendRejectedWith instanceof Error ? hostSendRejectedWith.message : null).toBe(
      'conversation_cancelled'
    )
    expect(firstDelivery).toEqual({ outcome: 'refused', reason: 'conversation_cancelled' })
    expect(recordedReceipt).toBeNull()
    expect(replayDelivery).toEqual({ outcome: 'refused', reason: 'conversation_cancelled' })
    expect(unavailableNotices).toHaveLength(1)
    expect(submissionsInJournal).toHaveLength(0)
    expect(linkedAfterUnknown?.sessionId).toBeUndefined()

    writeSpy.mockRestore()
    sendSpy.mockRestore()
    await svc.ownerDmSettings(bot.id, LARK_APP_ID, { mode: 'session', sessionId: selected })
    let controlDelivery: unknown = null
    let flippedBeforeBeforeRun = false
    vi.spyOn(rig.host, 'send').mockImplementation(async (caller, params) => {
      if (!flippedBeforeBeforeRun) {
        flippedBeforeBeforeRun = true
        await svc.ownerDmSettings(bot.id, LARK_APP_ID, { mode: 'independent' })
      }
      return origHostSend(caller, params)
    })
    vi.spyOn(seam, 'sendToExistingChat').mockImplementation(async (...args) => {
      const res = await origSendExisting(...args)
      controlDelivery = res
      return res
    })
    await server.pushEvent(LARK_APP_ID, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: OWNER_OPEN_ID }, sender_type: 'user' },
      message: {
        message_id: 'om_item1_control_before_run',
        chat_id: 'oc_owner_item1',
        chat_type: 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text: 'hello switched before beforeRun' })
      }
    })
    await vi.waitFor(() => expect(controlDelivery).not.toBeNull())
    await vi.waitFor(() =>
      expect(
        server.ops.filter((op) =>
          op.content?.includes('selection changed or its chat is unavailable')
        ).length
      ).toBe(2)
    )
    const controlReceipt = await receipts.recorded(key, 'om_item1_control_before_run')
    console.log(
      'EVIDENCE_ITEM_1B_CONTROL_BEFORE_RUN',
      JSON.stringify({
        controlDelivery,
        controlReceipt,
        unavailableNoticeCountAfterControl: server.ops.filter((op) =>
          op.content?.includes('selection changed or its chat is unavailable')
        ).length
      })
    )
    expect(controlDelivery).toEqual({ outcome: 'refused', reason: 'agent_not_reachable' })
    expect(controlReceipt).toBeNull()
  })
})
