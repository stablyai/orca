import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import { FakeLarkServer } from '../lark/__tests__/fake-lark-server'
import { LarkCredentialStore } from '../lark/lark-credential-store'
import { LarkHostService } from '../lark/lark-host-service'
import { saveAndConnectLarkApp } from '../lark/lark-setup-service'
import { LarkStateStore } from '../lark/lark-state-store'
import { runtimeLarkOwnerDmChats } from '../runtime/integrations/lark-owner-dm-chats'
import '../runtime/orchestration/db/contract-constants'
import '../runtime/orchestration/db/dispatch-row-writer'
import '../runtime/orchestration/db/messages/mailbox-routing-page'
import { createRealSeamHarness, HOME_CHAT_ID } from './local-dm-own-chats.test-fixture'

import {
  LARK_APP_ID,
  OWNER_OPEN_ID,
  BOT_OPEN_ID,
  makeScoutBot,
  ownerDmRegressionContext
} from './owner-dm-regression.test-fixture'

describe('owner DM pairing and reply integrity', () => {
  const { cleanups } = ownerDmRegressionContext()
  it('retains committed owner settings during reconnect and retry takeover', async () => {
    const bot = makeScoutBot()
    bot.chatSessionId = HOME_CHAT_ID
    bot.larkApps = [{ appId: LARK_APP_ID, region: 'lark', ownerOpenId: OWNER_OPEN_ID }]
    let active: LarkHostService | null = null
    const h = createRealSeamHarness(bot, () => active?.repliesFilled())
    cleanups.push(() => h.close(), h.installChatHost())
    const selected = testOrcaSessionId('00000501')
    h.addOwnerChat(selected)

    const server = new FakeLarkServer()
    server.registerApp({
      appId: LARK_APP_ID,
      appSecret: 'sec_item5_v1',
      botOpenId: BOT_OPEN_ID,
      botName: 'ReproScout'
    })
    await server.start()
    cleanups.push(() => server.close())

    const credPath = join(h.dir, 'apps.enc')
    const statePath = join(h.dir, 'lark-state.json')
    const credStore = new LarkCredentialStore(credPath)
    await credStore.saveApp({
      appId: LARK_APP_ID,
      appSecret: 'sec_item5_v1',
      region: 'lark',
      botId: bot.id,
      ownerOpenId: OWNER_OPEN_ID,
      botOpenId: BOT_OPEN_ID,
      botName: 'ReproScout'
    })
    const startService = async () => {
      const svc = new LarkHostService({
        userDataPath: h.dir,
        getBots: () => [bot],
        seam: () => h.seam,
        host: () => h.host,
        ownerDmChats: runtimeLarkOwnerDmChats(h.ownerDmRuntime),
        credentialStore: new LarkCredentialStore(credPath),
        stateStore: new LarkStateStore(statePath),
        replyJournal: () => h.replyJournal,
        isEnabled: () => true,
        domainOverride: server.baseUrl,
        now: h.getNow
      })
      active = svc
      await svc.start()
      await server.waitForClient(LARK_APP_ID)
      return svc
    }
    let svc = await startService()
    cleanups.push(() => active?.stop())

    await svc.ownerDmSettings(bot.id, LARK_APP_ID, { mode: 'home' })
    const beforeRotateDisk = (await credStore.getApp(LARK_APP_ID))!

    server.registerApp({
      appId: LARK_APP_ID,
      appSecret: 'sec_item5_v2',
      botOpenId: BOT_OPEN_ID,
      botName: 'ReproScout'
    })

    let saveReturnDuringAwait: unknown = null
    let diskRightAfterSave: {
      selection: unknown
      revision: string | undefined
      bindingId: string | undefined
    } | null = null

    await saveAndConnectLarkApp(
      svc,
      async (_botId, updater) => {
        const patch = updater(bot)
        bot.larkApps = patch.larkApps
        saveReturnDuringAwait = await svc.ownerDmSettings(bot.id, LARK_APP_ID, {
          mode: 'session',
          sessionId: selected
        })
        const diskNow = (await credStore.getApp(LARK_APP_ID))!
        diskRightAfterSave = {
          selection: diskNow.ownerDmSelection,
          revision: diskNow.ownerDmRevision,
          bindingId: diskNow.ownerDmBindingId
        }
      },
      {
        botId: bot.id,
        appId: LARK_APP_ID,
        appSecret: 'sec_item5_v2',
        region: 'lark',
        replaceAppId: LARK_APP_ID
      }
    )
    await server.waitForClient(LARK_APP_ID)

    const diskAfterReconnect = (await credStore.getApp(LARK_APP_ID))!
    const liveOwnerDmSettingsAfterReconnect = await svc.ownerDmSettings(bot.id, LARK_APP_ID)

    await server.pushEvent(LARK_APP_ID, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: OWNER_OPEN_ID }, sender_type: 'user' },
      message: {
        message_id: 'om_item5_after_reconnect',
        chat_id: 'oc_owner_item5',
        chat_type: 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text: 'after secret rotation' })
      }
    })
    await vi.waitFor(() => expect(h.messages(selected)).toHaveLength(1))
    const selectedCountBeforeRestart = h.messages(selected).length
    const homeCountBeforeRestart = h.messages(HOME_CHAT_ID).length

    svc.stop()
    svc = await startService()
    const liveSettingsAfterRestart = await svc.ownerDmSettings(bot.id, LARK_APP_ID)
    await server.pushEvent(LARK_APP_ID, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: OWNER_OPEN_ID }, sender_type: 'user' },
      message: {
        message_id: 'om_item5_after_restart',
        chat_id: 'oc_owner_item5',
        chat_type: 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text: 'after restart' })
      }
    })
    await vi.waitFor(() => expect(h.messages(selected)).toHaveLength(2))

    console.log(
      'EVIDENCE_ITEM_5_RECONNECT',
      JSON.stringify({
        beforeRotate: {
          installationId: beforeRotateDisk.installationId,
          bindingId: beforeRotateDisk.ownerDmBindingId,
          selection: beforeRotateDisk.ownerDmSelection,
          revision: beforeRotateDisk.ownerDmRevision
        },
        saveReturnDuringAwait,
        diskRightAfterSave,
        diskAfterReconnect: {
          installationId: diskAfterReconnect.installationId,
          bindingId: diskAfterReconnect.ownerDmBindingId,
          selection: diskAfterReconnect.ownerDmSelection,
          revision: diskAfterReconnect.ownerDmRevision
        },
        liveOwnerDmSettingsAfterReconnect: liveOwnerDmSettingsAfterReconnect.selection,
        routedBeforeRestart: {
          homeChatMessages: homeCountBeforeRestart,
          selectedSessionMessages: selectedCountBeforeRestart
        },
        liveSettingsAfterRestart: liveSettingsAfterRestart.selection,
        routedAfterRestartSelectedMessages: h.messages(selected).length
      })
    )

    expect(saveReturnDuringAwait).toMatchObject({
      selection: { mode: 'session', sessionId: selected }
    })
    expect(diskAfterReconnect.ownerDmSelection).toEqual({ mode: 'session', sessionId: selected })
    expect(diskAfterReconnect.ownerDmRevision).not.toBe(beforeRotateDisk.ownerDmRevision)
    expect(liveOwnerDmSettingsAfterReconnect.selection).toEqual({
      mode: 'session',
      sessionId: selected
    })
    expect(homeCountBeforeRestart).toBe(0)
    expect(selectedCountBeforeRestart).toBe(1)
    expect(liveSettingsAfterRestart.selection).toEqual({ mode: 'session', sessionId: selected })
    expect(h.messages(selected)).toHaveLength(2)

    const svcRetry = new LarkHostService({
      userDataPath: h.dir,
      getBots: () => [bot],
      seam: () => h.seam,
      host: () => h.host,
      ownerDmChats: runtimeLarkOwnerDmChats(h.ownerDmRuntime),
      credentialStore: new LarkCredentialStore(credPath),
      stateStore: new LarkStateStore(statePath),
      replyJournal: () => h.replyJournal,
      isEnabled: () => true,
      domainOverride: server.baseUrl,
      connectRetryBaseMs: 250,
      now: h.getNow
    })
    svc.stop()
    active = svcRetry
    await svcRetry.start()
    await server.waitForClient(LARK_APP_ID)
    await svcRetry.ownerDmSettings(bot.id, LARK_APP_ID, { mode: 'home' })
    const staleSnap = (await credStore.getApp(LARK_APP_ID))!
    const origConnect = svcRetry.wsManager.connectApp.bind(svcRetry.wsManager)
    const retried = Promise.withResolvers<void>()
    let failedOnce = false
    vi.spyOn(svcRetry.wsManager, 'connectApp').mockImplementation(async (args) => {
      if (!failedOnce) {
        failedOnce = true
        throw new Error('transient_ws_connect_error')
      }
      const result = await origConnect(args)
      retried.resolve()
      return result
    })
    const firstAttemptOk = await svcRetry.connectAppWithRetry(staleSnap)
    expect(firstAttemptOk).toBe(false)
    await svcRetry.ownerDmSettings(bot.id, LARK_APP_ID, { mode: 'session', sessionId: selected })
    expect((await svcRetry.ownerDmSettings(bot.id, LARK_APP_ID)).selection).toEqual({
      mode: 'session',
      sessionId: selected
    })
    await retried.promise
    await vi.waitFor(async () => {
      const liveNow = await svcRetry.ownerDmSettings(bot.id, LARK_APP_ID)
      expect(liveNow.selection).toEqual({ mode: 'session', sessionId: selected })
    })
    const diskAfterRetryTimer = (await credStore.getApp(LARK_APP_ID))!
    console.log(
      'EVIDENCE_ITEM_5B_RETRY_TIMER',
      JSON.stringify({
        diskSelectionAfterRetryTimer: diskAfterRetryTimer.ownerDmSelection,
        liveSelectionAfterRetryTimer: (await svcRetry.ownerDmSettings(bot.id, LARK_APP_ID))
          .selection
      })
    )
    expect(diskAfterRetryTimer.ownerDmSelection).toEqual({ mode: 'session', sessionId: selected })
  })
})
