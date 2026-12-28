import { rmSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { larkOwnerDmContainer } from '../lark/lark-owner-dm-key'
import { HOME_CHAT_ID } from './local-dm-own-chats.test-fixture'
import { seedLegacyOwnerDm } from './owner-dm-legacy.test-fixture'
import {
  LARK_APP_ID,
  OWNER_OPEN_ID,
  MEMBER_OPEN_ID,
  ownerDmRegressionContext
} from './owner-dm-regression.test-fixture'

describe('explicit desktop confirmation of ambiguous owner recovery', () => {
  const { cleanups } = ownerDmRegressionContext()

  it.each([true, false])(
    'restores only Independent after confirmation, firstUpgrade=%s',
    async (firstUpgrade) => {
      const s = await seedLegacyOwnerDm(cleanups, `confirm_${firstUpgrade}`, firstUpgrade)
      rmSync(s.sidecarPath, { force: true })
      const svc = s.makeSvc(s.credStore)
      await svc.start()
      await vi.waitFor(() =>
        expect(svc.wsManager.getConnectionState(LARK_APP_ID)).toBe('connected')
      )
      expect(svc.router.getActivePairingCode(LARK_APP_ID)).toBeUndefined()
      const offer = await svc.ownerDmSettings(s.bot.id, LARK_APP_ID)
      expect(offer.recovery?.token).toBeTruthy()
      expect((await s.credStore.getApp(LARK_APP_ID))?.ownerDmBindingId).toBeUndefined()
      await expect(svc.ownerDmSettings(s.bot.id, LARK_APP_ID, { mode: 'home' })).rejects.toThrow(
        'confirmation_required'
      )
      await expect(
        svc.ownerDmSettings(s.bot.id, LARK_APP_ID, undefined, 'forged-token')
      ).rejects.toThrow('recovery_changed')
      await expect(svc.ownerDmSettings('other-bot', LARK_APP_ID)).rejects.toThrow(
        'recovery_changed'
      )
      const ownerKey = `${LARK_APP_ID}:${larkOwnerDmContainer({
        ownerOpenId: OWNER_OPEN_ID,
        installationId: s.fullSaved.installationId!,
        pairingId: s.fullSaved.ownerDmBindingId!,
        chatId: 'oc_old_owner',
        sessionId: s.selected
      })}`
      const ownerAccount = `lark-owner-dm:${LARK_APP_ID}`
      for (const account of [ownerAccount, `lark:${LARK_APP_ID}`]) {
        await s.h.replyJournal.enqueueFilled!({
          account,
          deliveryId: `old_${account}`,
          conversation: { source: 'lark', externalId: ownerKey },
          sessionId: s.selected,
          bindingId: s.fullSaved.installationId,
          prose: 'do_not_replay_old_owner',
          filledAt: s.h.getNow()
        })
      }
      const push = (id: string, who: string, chat: string) =>
        s.server.pushEvent(LARK_APP_ID, 'im.message.receive_v1', {
          sender: { sender_id: { open_id: who }, sender_type: 'user' },
          message: {
            message_id: id,
            chat_id: chat,
            chat_type: 'p2p',
            message_type: 'text',
            content: JSON.stringify({ text: 'synthetic incoming' })
          }
        })
      await push('om_before', OWNER_OPEN_ID, 'oc_confirm_owner')
      await vi.waitFor(() =>
        expect(
          s.server.ops.some((op) =>
            op.content?.includes('This message was not sent to another chat')
          )
        ).toBe(true)
      )
      expect(
        s.h.seam.linkedChat({ source: 'lark', externalId: `${LARK_APP_ID}:oc_confirm_owner` })
      ).toBeNull()
      await push('om_member', MEMBER_OPEN_ID, 'oc_confirm_member')
      await vi.waitFor(() =>
        expect(
          s.h.seam.linkedChat({ source: 'lark', externalId: `${LARK_APP_ID}:oc_confirm_member` })
        ).not.toBeNull()
      )
      const result = await svc.ownerDmSettings(
        s.bot.id,
        LARK_APP_ID,
        undefined,
        offer.recovery!.token
      )
      expect(result.selection).toEqual({ mode: 'independent' })
      expect(result.recovery).toBeUndefined()
      const saved = (await s.credStore.getApp(LARK_APP_ID))!
      expect(saved.ownerDmBindingId).toBeTruthy()
      expect(saved.ownerDmBindingId).not.toBe(s.fullSaved.ownerDmBindingId)
      expect(await s.h.replyJournal.readOwed(ownerAccount, null, 20)).toEqual([])
      await svc.bridge.drainReplies(LARK_APP_ID)
      expect(s.server.ops.some((op) => op.content?.includes('do_not_replay_old_owner'))).toBe(false)
      await push('om_after', OWNER_OPEN_ID, 'oc_confirm_owner')
      await vi.waitFor(() =>
        expect(
          s.h.seam.linkedChat({ source: 'lark', externalId: `${LARK_APP_ID}:oc_confirm_owner` })
        ).not.toBeNull()
      )
      const session = s.h.seam.linkedChat({
        source: 'lark',
        externalId: `${LARK_APP_ID}:oc_confirm_owner`
      })!.sessionId
      expect(session).not.toBe(HOME_CHAT_ID)
      expect(session).not.toBe(s.selected)
      s.h.finishLatestInboundTurn(session, 'confirmed independent reply')
      await vi.waitFor(() =>
        expect(s.server.ops.some((op) => op.content?.includes('confirmed independent reply'))).toBe(
          true
        )
      )
      svc.stop()
      await vi.waitFor(() =>
        expect(svc.wsManager.getConnectionState(LARK_APP_ID)).toBe('disconnected')
      )
      const restarted = s.makeSvc(s.credStore)
      await restarted.start()
      await vi.waitFor(() =>
        expect(restarted.wsManager.getConnectionState(LARK_APP_ID)).toBe('connected')
      )
      expect((await restarted.ownerDmSettings(s.bot.id, LARK_APP_ID)).selection).toEqual({
        mode: 'independent'
      })
      await expect(
        restarted.ownerDmSettings(s.bot.id, LARK_APP_ID, undefined, offer.recovery!.token)
      ).rejects.toThrow('recovery_changed')
      await push('om_restart', OWNER_OPEN_ID, 'oc_confirm_owner')
      await vi.waitFor(() => expect(s.h.messages(session)).toHaveLength(2))
      await push('om_restart', OWNER_OPEN_ID, 'oc_confirm_owner')
      expect(s.h.messages(session)).toHaveLength(2)
    }
  )

  it('rejects stale confirmation at the credential mutation boundary without discarding a replacement queue', async () => {
    const s = await seedLegacyOwnerDm(cleanups, 'confirm_replacement', true)
    const svc = s.makeSvc(s.credStore)
    await svc.start()
    const offer = await svc.ownerDmSettings(s.bot.id, LARK_APP_ID)
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const update = s.credStore.updateApp.bind(s.credStore)
    vi.spyOn(s.credStore, 'updateApp').mockImplementationOnce(async (...args) => {
      entered.resolve()
      await release.promise
      return update(...args)
    })
    const confirming = svc.ownerDmSettings(s.bot.id, LARK_APP_ID, undefined, offer.recovery!.token)
    const rejected = expect(confirming).rejects.toThrow('recovery_changed')
    await entered.promise
    const replacement = await s.credStore.saveApp({
      appId: LARK_APP_ID,
      appSecret: s.fullSaved.appSecret,
      region: 'lark',
      botId: 'replacement-bot',
      ownerOpenId: 'ou_replacement'
    })
    await s.h.replyJournal.enqueueFilled!({
      account: `lark-owner-dm:${LARK_APP_ID}`,
      deliveryId: 'replacement_pending',
      conversation: { source: 'lark', externalId: `${LARK_APP_ID}:owner-dm/replacement` },
      sessionId: s.selected,
      bindingId: replacement.installationId,
      prose: 'legitimate replacement row',
      filledAt: s.h.getNow()
    })
    release.resolve()
    await rejected
    expect(await s.credStore.getApp(LARK_APP_ID)).toEqual(replacement)
    expect(await s.h.replyJournal.readOwed(`lark-owner-dm:${LARK_APP_ID}`, null, 20)).toHaveLength(
      1
    )
  })

  it('rechecks bot ownership after asynchronous queue retirement before granting the new generation', async () => {
    const s = await seedLegacyOwnerDm(cleanups, 'confirm_bot_changed', true)
    const svc = s.makeSvc(s.credStore)
    await svc.start()
    const offer = await svc.ownerDmSettings(s.bot.id, LARK_APP_ID)
    const entered = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    const sent = s.h.replyJournal.sent.bind(s.h.replyJournal)
    vi.spyOn(s.h.replyJournal, 'sent').mockImplementationOnce(async (keys) => {
      entered.resolve()
      await resume.promise
      return sent(keys)
    })
    const confirming = svc.ownerDmSettings(s.bot.id, LARK_APP_ID, undefined, offer.recovery!.token)
    const rejected = expect(confirming).rejects.toThrow('recovery_changed')
    await entered.promise
    s.bot.larkApps = [{ appId: LARK_APP_ID, region: 'lark', ownerOpenId: 'ou_changed_owner' }]
    resume.resolve()
    await rejected
    expect((await s.credStore.getApp(LARK_APP_ID))?.ownerDmBindingId).toBeUndefined()
  })
})
