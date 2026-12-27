import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import { FakeLarkServer } from '../lark/__tests__/fake-lark-server'
import { LarkCredentialStore } from '../lark/lark-credential-store'
import { LarkHostService } from '../lark/lark-host-service'
import { larkConversationExternalId, larkReplyAccount } from '../lark/lark-message-text'
import { larkOwnerDmContainer } from '../lark/lark-owner-dm-key'
import { LarkRestClient } from '../lark/lark-rest-client'
import { LarkStateStore } from '../lark/lark-state-store'
import { runtimeLarkOwnerDmChats } from '../runtime/integrations/lark-owner-dm-chats'
import '../runtime/orchestration/db/contract-constants'
import '../runtime/orchestration/db/dispatch-row-writer'
import '../runtime/orchestration/db/messages/mailbox-routing-page'
import { createRealSeamHarness, HOME_CHAT_ID } from './local-dm-own-chats.test-fixture'

import {
  LARK_APP_ID,
  OWNER_OPEN_ID,
  MEMBER_OPEN_ID,
  BOT_OPEN_ID,
  makeScoutBot,
  ownerDmRegressionContext
} from './owner-dm-regression.test-fixture'

describe('owner DM pairing and reply integrity', () => {
  const { cleanups } = ownerDmRegressionContext()
  it('retires revoked replies without claiming send permission was restored', async () => {
    const bot = makeScoutBot([
      { id: MEMBER_OPEN_ID, name: 'Member', source: 'lark', workspaceId: LARK_APP_ID }
    ])
    bot.chatSessionId = HOME_CHAT_ID
    bot.larkApps = [{ appId: LARK_APP_ID, region: 'lark', ownerOpenId: OWNER_OPEN_ID }]
    let active: LarkHostService | null = null
    const h = createRealSeamHarness(bot, () => active?.repliesFilled())
    cleanups.push(() => h.close(), h.installChatHost())
    const selected = testOrcaSessionId('00000301')
    h.addOwnerChat(selected)

    const server = new FakeLarkServer()
    server.registerApp({
      appId: LARK_APP_ID,
      appSecret: 'sec_item3',
      botOpenId: BOT_OPEN_ID,
      botName: 'ReproScout',
      sendAsBotMissing: true
    })
    await server.start()
    cleanups.push(() => server.close())

    const credStore = new LarkCredentialStore(join(h.dir, 'apps.enc'))
    const savedCred = await credStore.saveApp({
      appId: LARK_APP_ID,
      appSecret: 'sec_item3',
      region: 'lark',
      botId: bot.id,
      ownerOpenId: OWNER_OPEN_ID,
      botOpenId: BOT_OPEN_ID,
      botName: 'ReproScout',
      canSendReplies: false
    })
    active = new LarkHostService({
      userDataPath: h.dir,
      getBots: () => [bot],
      seam: () => h.seam,
      host: () => h.host,
      ownerDmChats: runtimeLarkOwnerDmChats(h.ownerDmRuntime),
      credentialStore: credStore,
      stateStore: new LarkStateStore(join(h.dir, 'lark-state.json')),
      replyJournal: () => h.replyJournal,
      isEnabled: () => true,
      domainOverride: server.baseUrl,
      now: h.getNow
    })
    await active.start()
    cleanups.push(() => active?.stop())
    await server.waitForClient(LARK_APP_ID)

    const account = larkReplyAccount(LARK_APP_ID, `${LARK_APP_ID}:owner-dm/`)
    const ownerExtId = larkConversationExternalId(
      LARK_APP_ID,
      larkOwnerDmContainer({
        pairingId: savedCred.ownerDmBindingId ?? savedCred.installationId!,
        installationId: savedCred.installationId!,
        ownerOpenId: OWNER_OPEN_ID,
        chatId: 'oc_owner_item3',
        sessionId: selected
      })
    )
    const memberExtId = larkConversationExternalId(LARK_APP_ID, 'oc_member_item3')

    await h.replyJournal.enqueueFilled!({
      account,
      deliveryId: '001_member_perm_fail',
      conversation: { source: 'lark', externalId: memberExtId },
      sessionId: HOME_CHAT_ID,
      prose: 'member reply blocked by missing permission',
      filledAt: h.getNow(),
      bindingId: savedCred.installationId
    })
    await h.replyJournal.enqueueFilled!({
      account,
      deliveryId: '002_owner_revoked_midpage',
      conversation: { source: 'lark', externalId: ownerExtId },
      sessionId: selected,
      prose: 'owner reply that must not send',
      filledAt: h.getNow(),
      bindingId: savedCred.installationId
    })

    let revokedDuringRow1 = false
    const origSendMsg = LarkRestClient.prototype.sendMessage
    vi.spyOn(LarkRestClient.prototype, 'sendMessage').mockImplementation(async function (
      this: LarkRestClient,
      input
    ) {
      if (!revokedDuringRow1 && input.receiveId === 'oc_member_item3') {
        revokedDuringRow1 = true
        await active!.updateAppMetadata(LARK_APP_ID, { ownerOpenId: undefined })
      }
      return origSendMsg.call(this, input)
    })

    const diskBefore = (await credStore.getApp(LARK_APP_ID))!
    expect(diskBefore.canSendReplies).toBe(false)

    await active.bridge.drainReplies(LARK_APP_ID)

    await vi.waitFor(async () => {
      const disk = await credStore.getApp(LARK_APP_ID)
      expect(disk?.canSendReplies).toBe(false)
    })
    const diskAfter = (await credStore.getApp(LARK_APP_ID))!
    const liveStatesAfter = await active.listAppStates(bot.id)
    const owedAfter = await h.replyJournal.readOwed(account, null, 20)
    const sentOps = server.ops.filter((op) => op.kind === 'send')

    console.log(
      'EVIDENCE_ITEM_3A_MIDPAGE_REVOKE',
      JSON.stringify({
        revokedDuringRow1,
        installationIdUnchanged: diskAfter.installationId === diskBefore.installationId,
        ownerOpenIdAfter: diskAfter.ownerOpenId ?? null,
        canSendRepliesBefore: diskBefore.canSendReplies,
        canSendRepliesDiskAfter: diskAfter.canSendReplies,
        canSendRepliesLiveAfter: liveStatesAfter[0]?.canSendReplies,
        successfulServerSendOps: sentOps.length,
        owedRowsAfterDrain: owedAfter.length
      })
    )

    expect(revokedDuringRow1).toBe(true)
    expect(diskAfter.ownerOpenId).toBeUndefined()
    expect(sentOps).toHaveLength(0) // ZERO messages ever sent to Lark!
    expect(owedAfter).toHaveLength(0) // Row 2 WAS retired (journal.sent called)!
    expect(diskAfter.installationId).toBe(diskBefore.installationId)
    expect(diskAfter.canSendReplies).toBe(false) // FALSELY flipped to true!
    expect(liveStatesAfter[0]?.canSendReplies).toBe(false)

    await active.updateAppMetadata(LARK_APP_ID, { canSendReplies: false })
    await h.replyJournal.enqueueFilled!({
      account,
      deliveryId: '003_owner_revoked_before_drain',
      conversation: { source: 'lark', externalId: ownerExtId },
      sessionId: selected,
      prose: 'already revoked before drain',
      filledAt: h.getNow(),
      bindingId: savedCred.installationId
    })
    await active.bridge.drainReplies(LARK_APP_ID)
    const diskControl = (await credStore.getApp(LARK_APP_ID))!
    const owedControl = await h.replyJournal.readOwed(account, null, 20)
    console.log(
      'EVIDENCE_ITEM_3B_CONTROL_BEFORE_LINE114',
      JSON.stringify({
        canSendRepliesControlDisk: diskControl.canSendReplies,
        owedRowsControl: owedControl.length
      })
    )
    expect(diskControl.canSendReplies).toBe(false)
    expect(owedControl).toHaveLength(0)
  })
})
