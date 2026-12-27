import { larkOwnerDmContainer } from '../lark/lark-owner-dm-key'
import { createHash } from 'node:crypto'
import { chmodSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import { setSecretStore } from '#shared/secure-storage/secret-store'
import { FakeLarkServer } from '../lark/__tests__/fake-lark-server'
import { LarkCredentialStore } from '../lark/lark-credential-store'
import { LarkHostService } from '../lark/lark-host-service'
import { LarkOwnerDmRoutingStore } from '../lark/lark-owner-dm-routing-store'
import { LarkStateStore } from '../lark/lark-state-store'
import { runtimeLarkOwnerDmChats } from '../runtime/integrations/lark-owner-dm-chats'
import '../runtime/orchestration/db/contract-constants'
import '../runtime/orchestration/db/dispatch-row-writer'
import '../runtime/orchestration/db/messages/mailbox-routing-page'
import { createRealSeamHarness, HOME_CHAT_ID } from './local-dm-own-chats.test-fixture'
import {
  BOT_OPEN_ID,
  LARK_APP_ID,
  makeScoutBot,
  MEMBER_OPEN_ID,
  OWNER_OPEN_ID,
  ownerDmRegressionContext
} from './owner-dm-regression.test-fixture'

function sidecarPathOf(credPath: string, appId: string): string {
  return `${credPath}.owner-${createHash('sha256').update(appId).digest('hex')}`
}

describe('PR #86252 Review 3 Group 3: legacy credential rewrite return with restore/write-back faults vs controls', () => {
  const { cleanups } = ownerDmRegressionContext()

  async function seedLegacyStrippedEnv(name: string) {
    setSecretStore({
      isEncryptionAvailable: () => true,
      describeProtectionGap: () => null,
      encryptString: (text) => Buffer.from(text),
      decryptString: (bytes) => bytes.toString()
    })
    const bot = makeScoutBot([
      { id: MEMBER_OPEN_ID, name: 'Member', source: 'lark', workspaceId: LARK_APP_ID },
      { id: OWNER_OPEN_ID, name: 'Owner as member', source: 'lark', workspaceId: LARK_APP_ID }
    ])
    bot.chatSessionId = HOME_CHAT_ID
    bot.larkApps = [{ appId: LARK_APP_ID, region: 'lark', ownerOpenId: OWNER_OPEN_ID }]
    let active: LarkHostService | null = null
    const h = createRealSeamHarness(bot, () => active?.repliesFilled())
    cleanups.push(() => h.close(), h.installChatHost())
    const selected = testOrcaSessionId('00000931')
    h.addOwnerChat(selected)

    const server = new FakeLarkServer()
    server.registerApp({
      appId: LARK_APP_ID,
      appSecret: `sec_g3_${name}`,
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
      appSecret: `sec_g3_${name}`,
      region: 'lark',
      botId: bot.id,
      ownerOpenId: OWNER_OPEN_ID,
      botOpenId: BOT_OPEN_ID,
      botName: 'ReproScout'
    })
    const makeSvc = (storeOverride?: LarkCredentialStore) =>
      new LarkHostService({
        userDataPath: h.dir,
        getBots: () => [bot],
        seam: () => h.seam,
        host: () => h.host,
        ownerDmChats: runtimeLarkOwnerDmChats(h.ownerDmRuntime),
        credentialStore: storeOverride ?? new LarkCredentialStore(credPath),
        stateStore: new LarkStateStore(statePath),
        replyJournal: () => h.replyJournal,
        isEnabled: () => true,
        domainOverride: server.baseUrl,
        connectRetryBaseMs: 25,
        now: h.getNow
      })

    // First run on HEAD: configure owner selection so sidecar is created, then stop
    const initialSvc = makeSvc(credStore)
    active = initialSvc
    await initialSvc.start()
    await server.waitForClient(LARK_APP_ID)
    await initialSvc.ownerDmSettings(bot.id, LARK_APP_ID, { mode: 'session', sessionId: selected })
    const fullSaved = (await credStore.getApp(LARK_APP_ID))!
    await vi.waitFor(() =>
      expect(initialSvc.wsManager.getConnectionState(LARK_APP_ID)).toBe('connected')
    )
    initialSvc.stop()
    await vi.waitFor(() =>
      expect(initialSvc.wsManager.getConnectionState(LARK_APP_ID)).toBe('disconnected')
    )
    server.connectCounts.clear()

    // Simulate legacy binary rewriting apps.enc without ownerDm* fields
    await credStore.overwriteWithApp({
      ...fullSaved,
      ownerDmBindingId: undefined,
      ownerDmSelection: undefined,
      ownerDmRevision: undefined
    })
    const strippedPrimary = (await credStore.getApp(LARK_APP_ID))!
    const sidecarPath = sidecarPathOf(credPath, LARK_APP_ID)

    cleanups.push(() => {
      try {
        chmodSync(sidecarPath, 0o600)
      } catch {}
      active?.stop()
    })

    return {
      bot,
      selected,
      h,
      server,
      credPath,
      statePath,
      credStore,
      sidecarPath,
      fullSaved,
      strippedPrimary,
      makeSvc: (storeOverride?: LarkCredentialStore) => {
        const svc = makeSvc(storeOverride)
        active = svc
        return svc
      }
    }
  }

  it('cleans the authoritative binding while runtime owner privileges are withheld', async () => {
    const s = await seedLegacyStrippedEnv('pending_cleanup')
    writeFileSync(s.sidecarPath, '{bad')
    const svc = s.makeSvc(s.credStore)
    await svc.start()
    await vi.waitFor(() => expect(svc.wsManager.getConnectionState(LARK_APP_ID)).toBe('connected'))
    await expect(svc.ownerDmSettings(s.bot.id, LARK_APP_ID)).rejects.toThrow(
      'owner_dm_pairing_required'
    )
    await svc.forgetBot(s.bot.id)
    expect(await s.credStore.getApp(LARK_APP_ID)).toBeNull()
    await expect(new LarkCredentialStore(s.sidecarPath).getApp(LARK_APP_ID)).resolves.toBeNull()
    expect(svc.getRestClient(LARK_APP_ID)).toBeNull()
  })

  it('revokes an unconfirmed generation and does not restore it on same-person re-pair', async () => {
    const s = await seedLegacyStrippedEnv('pending_repair')
    writeFileSync(s.sidecarPath, '{bad')
    const svc = s.makeSvc(s.credStore)
    await svc.start()
    await vi.waitFor(() => expect(svc.wsManager.getConnectionState(LARK_APP_ID)).toBe('connected'))
    const revoked = await svc.updateAppMetadata(LARK_APP_ID, { ownerOpenId: undefined })
    const paired = await svc.updateAppMetadata(LARK_APP_ID, { ownerOpenId: OWNER_OPEN_ID })
    expect(paired?.ownerDmBindingId).not.toBe(s.fullSaved.ownerDmBindingId)
    expect(paired?.ownerDmBindingId).not.toBe(revoked?.ownerDmBindingId)
    expect((await svc.ownerDmSettings(s.bot.id, LARK_APP_ID)).selection).toEqual({
      mode: 'independent'
    })
    const old = await new LarkOwnerDmRoutingStore(s.credPath).restore({
      ...s.fullSaved,
      ownerDmBindingId: undefined
    })
    expect(old.ownerDmBindingId).not.toBe(s.fullSaved.ownerDmBindingId)
  })

  it.each(['unreadable', 'malformed', 'schema', 'writeback', 'missing', 'mismatch', 'normal'])(
    'keeps ordinary traffic and fences owner recovery: %s',
    async (fault) => {
      const s = await seedLegacyStrippedEnv(fault)
      const originalSidecar = await new LarkCredentialStore(s.sidecarPath).getApp(LARK_APP_ID)
      expect(originalSidecar?.ownerDmBindingId).toBe(s.fullSaved.ownerDmBindingId)
      if (fault === 'unreadable') {
        chmodSync(s.sidecarPath, 0o000)
      }
      if (fault === 'malformed') {
        writeFileSync(s.sidecarPath, '{bad')
      }
      if (fault === 'schema') {
        writeFileSync(s.sidecarPath, JSON.stringify({ version: 1, apps: { invalid: {} } }))
      }
      if (fault === 'missing') {
        rmSync(s.sidecarPath)
      }
      if (fault === 'mismatch') {
        await new LarkOwnerDmRoutingStore(s.credPath).save({
          ...s.fullSaved,
          installationId: 'another-installation'
        })
      }
      const update =
        fault === 'writeback'
          ? vi.spyOn(s.credStore, 'updateApp').mockRejectedValueOnce(new Error('synthetic EROFS'))
          : null
      const externalId = `${LARK_APP_ID}:${larkOwnerDmContainer({
        pairingId: s.fullSaved.ownerDmBindingId!,
        installationId: s.fullSaved.installationId!,
        ownerOpenId: OWNER_OPEN_ID,
        chatId: 'oc_old_owner',
        sessionId: s.selected
      })}`
      const account = `lark-owner-dm:${LARK_APP_ID}`
      await s.h.replyJournal.enqueueFilled!({
        account,
        deliveryId: 'held_owner_reply',
        conversation: { source: 'lark', externalId },
        sessionId: s.selected,
        bindingId: s.fullSaved.installationId,
        prose: 'held synthetic reply',
        filledAt: s.h.getNow()
      })
      const svc = s.makeSvc(s.credStore)
      await svc.start()
      await s.server.waitForClient(LARK_APP_ID)
      await svc.bridge.drainReplies(LARK_APP_ID)
      expect(svc.getRestClient(LARK_APP_ID)).not.toBeNull()
      await vi.waitFor(() =>
        expect(svc.wsManager.getConnectionState(LARK_APP_ID)).toBe('connected')
      )
      await svc.updateAppMetadata(LARK_APP_ID, { canSendReplies: true })
      if (fault !== 'normal') {
        await s.server.pushEvent(LARK_APP_ID, 'im.message.receive_v1', {
          sender: { sender_id: { open_id: OWNER_OPEN_ID }, sender_type: 'user' },
          message: {
            message_id: `om_owner_${fault}`,
            chat_id: 'oc_recovery_owner',
            chat_type: 'p2p',
            message_type: 'text',
            content: JSON.stringify({ text: 'must not silently reroute' })
          }
        })
        await vi.waitFor(() =>
          expect(
            s.server.ops.some((op) =>
              op.content?.includes('This message was not sent to another chat')
            )
          ).toBe(true)
        )
        expect(
          s.h.seam.linkedChat({ source: 'lark', externalId: `${LARK_APP_ID}:oc_recovery_owner` })
        ).toBeNull()
        expect(s.h.messages(s.selected)).toHaveLength(0)
        await expect(svc.ownerDmSettings(s.bot.id, LARK_APP_ID)).rejects.toThrow(
          'owner_dm_pairing_required'
        )
        expect(await s.h.replyJournal.readOwed(account, null, 10)).toHaveLength(1)
        expect(
          s.server.ops.filter(
            (op) => op.kind === 'send' && op.content?.includes('held synthetic reply')
          )
        ).toHaveLength(0)
      } else {
        expect((await svc.ownerDmSettings(s.bot.id, LARK_APP_ID)).selection).toEqual({
          mode: 'session',
          sessionId: s.selected
        })
      }
      await s.server.pushEvent(LARK_APP_ID, 'im.message.receive_v1', {
        sender: { sender_id: { open_id: MEMBER_OPEN_ID }, sender_type: 'user' },
        message: {
          message_id: `om_member_${fault}`,
          chat_id: 'oc_member',
          chat_type: 'p2p',
          message_type: 'text',
          content: JSON.stringify({ text: 'ordinary member traffic' })
        }
      })
      await vi.waitFor(() =>
        expect(
          s.h.seam.linkedChat({ source: 'lark', externalId: `${LARK_APP_ID}:oc_member` })
        ).not.toBeNull()
      )
      svc.stop()
      update?.mockRestore()
      if (fault !== 'normal') {
        try {
          chmodSync(s.sidecarPath, 0o600)
        } catch {}
        await new LarkOwnerDmRoutingStore(s.credPath).save(s.fullSaved)
        const recovered = s.makeSvc(s.credStore)
        await recovered.start()
        await s.server.waitForClient(LARK_APP_ID)
        await recovered.bridge.drainReplies(LARK_APP_ID)
        await vi.waitFor(async () =>
          expect(await s.h.replyJournal.readOwed(account, null, 10)).toHaveLength(0)
        )
        expect(
          s.server.ops.filter(
            (op) => op.kind === 'send' && op.content?.includes('held synthetic reply')
          )
        ).toHaveLength(1)
        expect((await recovered.ownerDmSettings(s.bot.id, LARK_APP_ID)).selection).toEqual({
          mode: 'session',
          sessionId: s.selected
        })
      }
    }
  )
})
