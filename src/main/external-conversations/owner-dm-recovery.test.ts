import { chmodSync, rmSync, writeFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { LarkCredentialStore } from '../lark/lark-credential-store'
import { LarkOwnerDmRoutingStore } from '../lark/lark-owner-dm-routing-store'
import { larkOwnerDmContainer } from '../lark/lark-owner-dm-key'
import {
  LARK_APP_ID,
  MEMBER_OPEN_ID,
  OWNER_OPEN_ID,
  ownerDmRegressionContext
} from './owner-dm-regression.test-fixture'
import { seedLegacyOwnerDm } from './owner-dm-legacy.test-fixture'

describe('owner recovery failure isolation', () => {
  const { cleanups } = ownerDmRegressionContext()
  const seedLegacyStrippedEnv = (name: string) => seedLegacyOwnerDm(cleanups, name)

  it('cleans the authoritative binding while runtime owner privileges are withheld', async () => {
    const s = await seedLegacyStrippedEnv('pending_cleanup')
    writeFileSync(s.sidecarPath, '{bad')
    const svc = s.makeSvc(s.credStore)
    await svc.start()
    await vi.waitFor(() => expect(svc.wsManager.getConnectionState(LARK_APP_ID)).toBe('connected'))
    await expect(svc.ownerDmSettings(s.bot.id, LARK_APP_ID)).resolves.toMatchObject({
      recovery: { token: expect.any(String) }
    })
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
        await expect(svc.ownerDmSettings(s.bot.id, LARK_APP_ID)).resolves.toMatchObject({
          recovery: { token: expect.any(String) }
        })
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
