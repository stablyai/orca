import { rmSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { setSecretStore } from '#shared/secure-storage/secret-store'
import Database from '../sqlite/sync-database'
import { recordJournalConnectorReplies } from '../native-chat/agent-session-journal/connector-replies/journal-connector-replies'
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

async function queueRecoveryRows(s: Awaited<ReturnType<typeof seedLegacyOwnerDm>>) {
  const container = (installationId: string) =>
    `${LARK_APP_ID}:${larkOwnerDmContainer({
      ownerOpenId: OWNER_OPEN_ID,
      installationId,
      pairingId: s.fullSaved.ownerDmBindingId!,
      chatId: 'oc_old_owner',
      sessionId: s.selected
    })}`
  const old = container(s.fullSaved.installationId!)
  for (const account of [`lark-owner-dm:${LARK_APP_ID}`, `lark:${LARK_APP_ID}`]) {
    await s.h.replyJournal.enqueueFilled!({
      account,
      deliveryId: `filled_${account}`,
      conversation: { source: 'lark', externalId: old },
      sessionId: s.selected,
      bindingId: s.fullSaved.installationId,
      prose: 'old_private_reply',
      filledAt: s.h.getNow()
    })
  }
  const db = new Database(join(s.h.dir, 'journal.db'))
  try {
    const rows = [
      ['old_owner', `lark-owner-dm:${LARK_APP_ID}`, old, s.fullSaved.installationId],
      ['old_legacy', `lark:${LARK_APP_ID}`, old, s.fullSaved.installationId],
      ['member', `lark:${LARK_APP_ID}`, `${LARK_APP_ID}:oc_member`, s.fullSaved.installationId],
      ['group', `lark:${LARK_APP_ID}`, `${LARK_APP_ID}:omt_group`, s.fullSaved.installationId],
      [
        'stale_install',
        `lark-owner-dm:${LARK_APP_ID}`,
        container('stale_installation'),
        'stale_installation'
      ]
    ] as const
    for (const [deliveryId, account, externalId, bindingId] of rows) {
      recordJournalConnectorReplies(db, { sessionId: s.selected, epoch: 'e1' }, deliveryId, false, {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: deliveryId }],
        connectorDelivery: {
          account,
          deliveryId,
          conversation: { source: 'lark', externalId },
          bindingId
        }
      })
    }
  } finally {
    db.close()
  }
}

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
      botId: s.bot.id,
      ownerOpenId: OWNER_OPEN_ID
    })
    expect(replacement.installationId).not.toBe(s.fullSaved.installationId)
    await s.h.replyJournal.enqueueFilled!({
      account: `lark-owner-dm:${LARK_APP_ID}`,
      deliveryId: 'replacement_pending',
      conversation: {
        source: 'lark',
        externalId: `${LARK_APP_ID}:${larkOwnerDmContainer({ ownerOpenId: OWNER_OPEN_ID, installationId: replacement.installationId!, pairingId: replacement.ownerDmBindingId!, chatId: 'oc_replacement_owner', sessionId: s.selected })}`
      },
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

  it('rechecks bot ownership after confirmation preparation before committing the new generation', async () => {
    const s = await seedLegacyOwnerDm(cleanups, 'confirm_bot_changed', true)
    const svc = s.makeSvc(s.credStore)
    await svc.start()
    const offer = await svc.ownerDmSettings(s.bot.id, LARK_APP_ID)
    const entered = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    const update = s.credStore.updateApp.bind(s.credStore)
    vi.spyOn(s.credStore, 'updateApp').mockImplementationOnce((id, patch, expected, before) =>
      update(id, patch, expected, async () => {
        await before?.()
        entered.resolve()
        await resume.promise
      })
    )
    const confirming = svc.ownerDmSettings(s.bot.id, LARK_APP_ID, undefined, offer.recovery!.token)
    const rejected = expect(confirming).rejects.toThrow('recovery_changed')
    await entered.promise
    s.bot.larkApps = [{ appId: LARK_APP_ID, region: 'lark', ownerOpenId: 'ou_changed_owner' }]
    resume.resolve()
    await rejected
    expect((await s.credStore.getApp(LARK_APP_ID))?.ownerDmBindingId).toBeUndefined()
  })
  it('preserves replies and the valid sidecar on primary failure, then retries after reconstruction', async () => {
    const s = await seedLegacyOwnerDm(cleanups, 'confirmation_write_failure')
    const sidecar = readFileSync(s.sidecarPath)
    rmSync(s.sidecarPath)
    const svc = s.makeSvc(s.credStore)
    await svc.start()
    writeFileSync(s.sidecarPath, sidecar)
    await queueRecoveryRows(s)
    const before = await s.h.replyJournal.read()
    const offer = await svc.ownerDmSettings(s.bot.id, LARK_APP_ID)
    const update = s.credStore.updateApp.bind(s.credStore)
    let injected = false
    vi.spyOn(s.credStore, 'updateApp').mockImplementationOnce((id, patch, expected, prepare) =>
      update(id, patch, expected, async () => {
        await prepare?.()
        setSecretStore({
          isEncryptionAvailable: () => true,
          describeProtectionGap: () => null,
          encryptString: () => {
            injected = true
            throw new Error('synthetic primary write failure')
          },
          decryptString: (bytes) => bytes.toString()
        })
      })
    )
    await expect(
      svc.ownerDmSettings(s.bot.id, LARK_APP_ID, undefined, offer.recovery!.token)
    ).rejects.toThrow()
    expect(injected).toBe(true)
    expect((await s.credStore.getApp(LARK_APP_ID))?.ownerDmBindingId).toBeUndefined()
    const preservedSidecar = readFileSync(s.sidecarPath)
    expect(preservedSidecar.length).toBe(sidecar.length)
    expect(preservedSidecar.equals(sidecar)).toBe(true)
    expect(await s.h.replyJournal.read()).toEqual(before)
    expect(existsSync(`${s.sidecarPath}.confirmation`)).toBe(true)
    setSecretStore({
      isEncryptionAvailable: () => true,
      describeProtectionGap: () => null,
      encryptString: (text) => Buffer.from(text),
      decryptString: (bytes) => bytes.toString()
    })
    svc.stop()
    const restarted = s.makeSvc(s.credStore)
    await restarted.start()
    const retry = await restarted.ownerDmSettings(s.bot.id, LARK_APP_ID)
    expect(retry.recovery?.token).toBeTruthy()
    expect((await s.credStore.getApp(LARK_APP_ID))?.ownerDmBindingId).toBeUndefined()
    expect(await s.h.replyJournal.read()).toEqual(before)
    const result = await restarted.ownerDmSettings(
      s.bot.id,
      LARK_APP_ID,
      undefined,
      retry.recovery!.token
    )
    expect(result.selection).toEqual({ mode: 'independent' })
    expect((await s.h.replyJournal.read()).map((row) => row.deliveryId).sort()).toEqual([
      'group',
      'member'
    ])
    expect(existsSync(`${s.sidecarPath}.confirmation`)).toBe(false)
    expect(s.server.ops.some((op) => op.content?.includes('old_private_reply'))).toBe(false)
  })

  it('retries committed cleanup after a queue failure without replaying old replies', async () => {
    const s = await seedLegacyOwnerDm(cleanups, 'confirmation_cleanup_failure', true)
    const svc = s.makeSvc(s.credStore)
    await svc.start()
    await queueRecoveryRows(s)
    const offer = await svc.ownerDmSettings(s.bot.id, LARK_APP_ID)
    const sent = vi
      .spyOn(s.h.replyJournal, 'sent')
      .mockRejectedValue(new Error('synthetic queue unavailable'))
    const result = await svc.ownerDmSettings(
      s.bot.id,
      LARK_APP_ID,
      undefined,
      offer.recovery!.token
    )
    expect(result.selection).toEqual({ mode: 'independent' })
    const binding = (await s.credStore.getApp(LARK_APP_ID))!.ownerDmBindingId
    expect(binding).toBeTruthy()
    expect(existsSync(`${s.sidecarPath}.confirmation`)).toBe(true)
    expect(s.server.ops.some((op) => op.content?.includes('old_private_reply'))).toBe(false)
    await svc.ownerDmSettings(s.bot.id, LARK_APP_ID, { mode: 'home' })
    expect(existsSync(`${s.sidecarPath}.confirmation`)).toBe(true)
    svc.stop()
    sent.mockRestore()
    await s.h.replyJournal.enqueueFilled!({
      account: `lark-owner-dm:${LARK_APP_ID}`,
      deliveryId: 'current_home',
      conversation: {
        source: 'lark',
        externalId: `${LARK_APP_ID}:${larkOwnerDmContainer({
          ownerOpenId: OWNER_OPEN_ID,
          installationId: s.fullSaved.installationId!,
          pairingId: binding!,
          chatId: 'oc_current_home',
          sessionId: HOME_CHAT_ID
        })}`
      },
      sessionId: HOME_CHAT_ID,
      bindingId: s.fullSaved.installationId,
      prose: 'current_home_reply',
      filledAt: s.h.getNow()
    })
    const restarted = s.makeSvc(s.credStore)
    await restarted.start()
    expect((await s.credStore.getApp(LARK_APP_ID))!.ownerDmBindingId).toBe(binding)
    expect((await restarted.ownerDmSettings(s.bot.id, LARK_APP_ID)).recovery).toBeUndefined()
    expect((await restarted.ownerDmSettings(s.bot.id, LARK_APP_ID)).selection).toEqual({
      mode: 'home'
    })
    await vi.waitFor(() =>
      expect(
        s.server.ops.filter(
          (op) =>
            op.kind === 'send' &&
            op.targetId === 'oc_current_home' &&
            op.content?.includes('current_home_reply')
        )
      ).toHaveLength(1)
    )
    await vi.waitFor(async () =>
      expect((await s.h.replyJournal.read()).some((row) => row.deliveryId === 'current_home')).toBe(
        false
      )
    )
    expect(s.server.ops.some((op) => op.content?.includes('old_private_reply'))).toBe(false)
    expect((await s.h.replyJournal.read()).map((row) => row.deliveryId).sort()).toEqual([
      'group',
      'member'
    ])
    expect(existsSync(`${s.sidecarPath}.confirmation`)).toBe(false)
  })
  it('keeps the committed result distinct from a later owner change during cleanup', async () => {
    const s = await seedLegacyOwnerDm(cleanups, 'confirmation_postcommit_owner_change', true)
    const svc = s.makeSvc(s.credStore)
    await svc.start()
    await queueRecoveryRows(s)
    const offer = await svc.ownerDmSettings(s.bot.id, LARK_APP_ID)
    const beforeCommit = readFileSync(s.credPath)
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const sent = s.h.replyJournal.sent.bind(s.h.replyJournal)
    vi.spyOn(s.h.replyJournal, 'sent').mockImplementationOnce(async (keys) => {
      entered.resolve()
      await release.promise
      return sent(keys)
    })
    const confirming = svc.ownerDmSettings(s.bot.id, LARK_APP_ID, undefined, offer.recovery!.token)
    await entered.promise
    expect(readFileSync(s.credPath).equals(beforeCommit)).toBe(false)
    s.bot.larkApps = [
      { appId: LARK_APP_ID, region: 'lark', ownerOpenId: 'ou_postcommit_successor' }
    ]
    release.resolve()
    expect((await confirming).selection).toEqual({ mode: 'independent' })
    const committed = (await s.credStore.getApp(LARK_APP_ID))?.ownerDmBindingId
    expect(committed).toBeTruthy()
    expect(existsSync(`${s.sidecarPath}.confirmation`)).toBe(true)
    expect(s.server.ops.some((op) => op.content?.includes('old_private_reply'))).toBe(false)
    svc.stop()
    const restarted = s.makeSvc(s.credStore)
    await restarted.start()
    expect((await s.credStore.getApp(LARK_APP_ID))?.ownerDmBindingId).toBe(committed)
    await expect(restarted.ownerDmSettings(s.bot.id, LARK_APP_ID)).rejects.toThrow(
      'recovery_changed'
    )
    expect(s.server.ops.some((op) => op.content?.includes('old_private_reply'))).toBe(false)
  })
})
