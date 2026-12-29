import { completeLarkOwnerPairing } from '../lark/lark-identity-lookup'
import { LarkRestClient } from '../lark/lark-rest-client'

import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import { setSecretStore } from '#shared/secure-storage/secret-store'
import { FakeLarkServer } from '../lark/__tests__/fake-lark-server'
import { LarkCredentialStore } from '../lark/lark-credential-store'
import { LarkHostService } from '../lark/lark-host-service'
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
  it('keeps owner replies outside the legacy consumer account and restores a valid pairing after an old metadata rewrite', async () => {
    setSecretStore({
      isEncryptionAvailable: () => true,
      describeProtectionGap: () => null,
      encryptString: (text) => Buffer.from(text),
      decryptString: (bytes) => bytes.toString()
    })
    const bot = makeScoutBot()
    bot.chatSessionId = HOME_CHAT_ID
    bot.larkApps = [{ appId: LARK_APP_ID, region: 'lark', ownerOpenId: OWNER_OPEN_ID }]
    let active: LarkHostService | null = null
    const h = createRealSeamHarness(bot, () => active?.repliesFilled())
    cleanups.push(() => h.close(), h.installChatHost())
    const selected = testOrcaSessionId('00000701')
    h.addOwnerChat(selected)
    const server = new FakeLarkServer()
    server.registerApp({
      appId: LARK_APP_ID,
      appSecret: 'synthetic',
      botOpenId: BOT_OPEN_ID,
      botName: 'Scout'
    })
    await server.start()
    cleanups.push(() => server.close())
    const path = join(h.dir, 'apps.enc')
    const statePath = join(h.dir, 'lark-state.json')
    const store = new LarkCredentialStore(path)
    await store.saveApp({
      appId: LARK_APP_ID,
      appSecret: 'synthetic',
      region: 'lark',
      botId: bot.id,
      ownerOpenId: OWNER_OPEN_ID,
      botOpenId: BOT_OPEN_ID
    })
    let state = new LarkStateStore(statePath)
    const start = async () => {
      const svc = new LarkHostService({
        userDataPath: h.dir,
        getBots: () => [bot],
        seam: () => h.seam,
        host: () => h.host,
        ownerDmChats: runtimeLarkOwnerDmChats(h.ownerDmRuntime),
        credentialStore: new LarkCredentialStore(path),
        stateStore: state,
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
    let svc = await start()
    cleanups.push(() => active?.stop())
    await svc.ownerDmSettings(bot.id, LARK_APP_ID, { mode: 'session', sessionId: selected })
    await server.pushEvent(LARK_APP_ID, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: OWNER_OPEN_ID }, sender_type: 'user' },
      message: {
        message_id: 'om_downgrade_pending',
        chat_id: 'oc_owner_downgrade',
        chat_type: 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text: 'retain across downgrade' })
      }
    })
    await vi.waitFor(() => expect(h.messages(selected)).toHaveLength(1))
    const offline = vi
      .spyOn(LarkRestClient.prototype, 'sendMessage')
      .mockRejectedValue(new Error('offline'))
    h.finishLatestInboundTurn(selected, 'recover after old consumer')
    const ownerAccount = `lark-owner-dm:${LARK_APP_ID}`
    await h.waitOwed(ownerAccount, 'recover after old consumer')
    await svc.bridge.drainReplies()
    svc.stop()
    await state.flush()
    h.reopenJournal()
    // This is the exact indexed account query used by the old consumer; it cannot see or retire the row.
    expect(await h.replyJournal.readOwed(`lark:${LARK_APP_ID}`, null, 50)).toEqual([])
    expect(await h.replyJournal.readOwed(ownerAccount, null, 50)).toHaveLength(1)
    const originalExternal = h.seam.linkForSession(selected)!.externalId
    const saved = (await store.getApp(LARK_APP_ID))!
    // Simulate its schema-stripping metadata rewrite while retaining the old supported pairing fields.
    await store.overwriteWithApp({
      ...saved,
      ownerDmBindingId: undefined,
      ownerDmSelection: undefined,
      ownerDmRevision: undefined
    })
    state = new LarkStateStore(statePath)
    offline.mockRestore()
    svc = await start()
    expect((await svc.ownerDmSettings(bot.id, LARK_APP_ID)).selection).toEqual({
      mode: 'session',
      sessionId: selected
    })
    await vi.waitFor(() =>
      expect(
        server.ops.filter((op) => op.content?.includes('recover after old consumer'))
      ).toHaveLength(1)
    )
    const hold = vi
      .spyOn(LarkRestClient.prototype, 'sendMessage')
      .mockRejectedValue(new Error('offline'))
    h.runWorkerReportTurn(selected, 'revoked pending owner answer')
    await h.waitOwed(ownerAccount, 'revoked pending owner answer')
    await svc.updateAppMetadata(LARK_APP_ID, { ownerOpenId: undefined })
    svc.stop()
    await state.flush()
    h.reopenJournal()
    expect(await h.replyJournal.readOwed(`lark:${LARK_APP_ID}`, null, 50)).toEqual([])
    const revoked = (await store.getApp(LARK_APP_ID))!
    await store.overwriteWithApp({
      ...revoked,
      ownerDmBindingId: undefined,
      ownerDmSelection: undefined,
      ownerDmRevision: undefined
    })
    state = new LarkStateStore(statePath)
    hold.mockRestore()
    svc = await start()
    await svc.bridge.drainReplies()
    expect(server.ops.some((op) => op.content?.includes('revoked pending owner answer'))).toBe(
      false
    )
    expect(await h.replyJournal.readOwed(ownerAccount, null, 50)).toEqual([])
    const verifyOldReplyBlocked = async (id: string) => {
      await h.replyJournal.enqueueFilled!({
        account: ownerAccount,
        deliveryId: id,
        conversation: { source: 'lark', externalId: originalExternal },
        sessionId: selected,
        bindingId: saved.installationId,
        prose: id,
        filledAt: h.getNow()
      })
      await svc.bridge.drainReplies()
      expect(server.ops.some((op) => op.content?.includes(id))).toBe(false)
      expect(await h.replyJournal.readOwed(ownerAccount, null, 50)).toEqual([])
    }
    await svc.updateAppMetadata(LARK_APP_ID, { ownerOpenId: OWNER_OPEN_ID })
    const repaired = (await store.getApp(LARK_APP_ID))!
    expect(repaired.ownerDmBindingId).not.toBe(saved.ownerDmBindingId)
    await svc.connectAppWithRetry(saved)
    expect((await svc.ownerDmSettings(bot.id, LARK_APP_ID)).selection).toEqual({
      mode: 'independent'
    })
    await verifyOldReplyBlocked('old-generation-after-same-owner-repair')
    await svc.updateAppMetadata(LARK_APP_ID, { ownerOpenId: 'ou_new_owner' })
    bot.larkApps = [{ appId: LARK_APP_ID, region: 'lark', ownerOpenId: 'ou_new_owner' }]
    await svc.connectAppWithRetry(saved)
    expect((await store.getApp(LARK_APP_ID))!.ownerOpenId).toBe('ou_new_owner')
    await verifyOldReplyBlocked('old-generation-after-owner-replacement')
    const newInstall = await store.saveApp({
      ...(await store.getApp(LARK_APP_ID))!,
      installationId: undefined
    })
    expect(newInstall.installationId).not.toBe(saved.installationId)
    await svc.connectAppWithRetry(saved)
    await verifyOldReplyBlocked('old-generation-after-installation-replacement')
    await svc.updateAppMetadata(LARK_APP_ID, { ownerOpenId: undefined })
    const stalePairing = (await store.getApp(LARK_APP_ID))!
    const probing = Promise.withResolvers<Awaited<ReturnType<LarkRestClient['probeAccess']>>>()
    const probe = vi
      .spyOn(LarkRestClient.prototype, 'probeAccess')
      .mockImplementation(() => probing.promise)
    const completing = completeLarkOwnerPairing(
      svc,
      stalePairing,
      OWNER_OPEN_ID,
      'oc_stale_pairing'
    )
    await svc.updateAppMetadata(LARK_APP_ID, { ownerOpenId: 'ou_intermediate_owner' })
    await svc.updateAppMetadata(LARK_APP_ID, { ownerOpenId: undefined })
    const revokedAgain = (await store.getApp(LARK_APP_ID))!
    probing.resolve({ status: 'connected', groupMsgStatus: 'active' })
    await completing
    probe.mockRestore()
    expect((await store.getApp(LARK_APP_ID))!.ownerOpenId).toBeUndefined()
    expect((await store.getApp(LARK_APP_ID))!.ownerDmBindingId).toBe(revokedAgain.ownerDmBindingId)
  })
})
