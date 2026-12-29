import { sendLocalFiles } from '../local-connectors/outbound-files'
import { ConnectorActError } from '../runtime/rpc/methods/connectors/connector-act-error'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import { FakeLarkServer } from '../lark/__tests__/fake-lark-server'
import { LarkCredentialStore } from '../lark/lark-credential-store'
import { LarkHostService } from '../lark/lark-host-service'
import { larkConversationExternalId, larkReplyAccount } from '../lark/lark-message-text'
import { larkOwnerDmContainer } from '../lark/lark-owner-dm-key'
import { LarkApiError, LarkRestClient } from '../lark/lark-rest-client'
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
  const { cleanups, makeTempDir } = ownerDmRegressionContext()
  it('blocks owner uploads and sends after revocation across asynchronous and fallback boundaries', async () => {
    const tmpFilesDir = makeTempDir('item6-files-')
    const docFile1 = join(tmpFilesDir, 'report1.txt')
    const docFile2 = join(tmpFilesDir, 'report2.txt')
    const imgFile = join(tmpFilesDir, 'diagram.png')
    writeFileSync(docFile1, 'synthetic test document 1')
    writeFileSync(docFile2, 'synthetic test document 2')
    writeFileSync(imgFile, Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'))

    async function bootScenario(
      name: string,
      serverOverrides: Partial<Parameters<FakeLarkServer['registerApp']>[0]> = {}
    ) {
      const bot = makeScoutBot()
      bot.chatSessionId = HOME_CHAT_ID
      bot.larkApps = [{ appId: LARK_APP_ID, region: 'lark', ownerOpenId: OWNER_OPEN_ID }]
      let active: LarkHostService | null = null
      const h = createRealSeamHarness(bot, () => active?.repliesFilled())
      cleanups.push(() => h.close(), h.installChatHost())
      const selected = testOrcaSessionId('00000601')
      h.addOwnerChat(selected)
      const server = new FakeLarkServer()
      server.registerApp({
        appId: LARK_APP_ID,
        appSecret: `sec_item6_${name}`,
        botOpenId: BOT_OPEN_ID,
        botName: 'ReproScout',
        ...serverOverrides
      })
      await server.start()
      cleanups.push(() => server.close())
      const credStore = new LarkCredentialStore(join(h.dir, 'apps.enc'))
      const cred = await credStore.saveApp({
        appId: LARK_APP_ID,
        appSecret: `sec_item6_${name}`,
        region: 'lark',
        botId: bot.id,
        ownerOpenId: OWNER_OPEN_ID,
        botOpenId: BOT_OPEN_ID,
        botName: 'ReproScout'
      })
      const stateStore = new LarkStateStore(join(h.dir, 'lark-state.json'))
      active = new LarkHostService({
        userDataPath: h.dir,
        getBots: () => [bot],
        seam: () => h.seam,
        host: () => h.host,
        ownerDmChats: runtimeLarkOwnerDmChats(h.ownerDmRuntime),
        credentialStore: credStore,
        stateStore,
        replyJournal: () => h.replyJournal,
        isEnabled: () => true,
        domainOverride: server.baseUrl,
        now: h.getNow
      })
      await active.start()
      cleanups.push(() => active?.stop())
      await server.waitForClient(LARK_APP_ID)
      await active.ownerDmSettings(bot.id, LARK_APP_ID, { mode: 'session', sessionId: selected })
      const ownerExtId = larkConversationExternalId(
        LARK_APP_ID,
        larkOwnerDmContainer({
          pairingId: cred.ownerDmBindingId ?? cred.installationId!,
          installationId: cred.installationId!,
          ownerOpenId: OWNER_OPEN_ID,
          chatId: 'oc_owner_item6',
          sessionId: selected
        })
      )
      return { bot, h, selected, server, credStore, stateStore, svc: active, cred, ownerExtId }
    }

    {
      const s = await bootScenario('6a_card_settle')
      s.stateStore.upsertPendingStatusCard({
        appId: LARK_APP_ID,
        externalId: s.ownerExtId,
        messageId: 'om_status_card_6a',
        deliveryIds: ['om_in_6a'],
        createdAt: s.h.getNow()
      })
      await s.h.replyJournal.enqueueFilled!({
        account: larkReplyAccount(LARK_APP_ID, `${LARK_APP_ID}:owner-dm/`),
        deliveryId: 'om_in_6a',
        conversation: { source: 'lark', externalId: s.ownerExtId },
        sessionId: s.selected,
        prose: 'SECRET_ANSWER_AFTER_CARD_SETTLE_REVOKE',
        filledAt: s.h.getNow(),
        bindingId: s.cred.installationId
      })
      let sendsAtRevocation = -1
      const origPatch = LarkRestClient.prototype.patchCardMessage
      const patchSpy = vi
        .spyOn(LarkRestClient.prototype, 'patchCardMessage')
        .mockImplementation(async function (this: LarkRestClient, msgId, card, opts) {
          if (msgId === 'om_status_card_6a') {
            sendsAtRevocation = s.server.ops.filter((op) => op.kind === 'send').length
            await s.svc.updateAppMetadata(LARK_APP_ID, { ownerOpenId: undefined })
          }
          return origPatch.call(this, msgId, card, opts)
        })
      await s.svc.bridge.drainReplies(LARK_APP_ID)
      patchSpy.mockRestore()
      const leakedOps = s.server.ops.filter(
        (op) => op.kind === 'send' && op.content?.includes('SECRET_ANSWER_AFTER_CARD_SETTLE_REVOKE')
      )
      console.log(
        'EVIDENCE_ITEM_6A_TEXT_CARD_SETTLE',
        JSON.stringify({
          sendsInitiatedBeforeRevocation: sendsAtRevocation,
          leakedAnswerSentAfterRevocation: leakedOps.length > 0,
          leakedMsgTypes: leakedOps.map((o) => o.msgType)
        })
      )
      expect(sendsAtRevocation).toBe(0)
      expect(leakedOps).toHaveLength(0)
    }

    {
      const s = await bootScenario('6b_230099_fallback', {
        sendErrors: [
          {
            msgType: 'interactive',
            httpStatus: 400,
            code: 230099,
            msg: 'Failed to create card content'
          }
        ]
      })
      await s.h.replyJournal.enqueueFilled!({
        account: larkReplyAccount(LARK_APP_ID, `${LARK_APP_ID}:owner-dm/`),
        deliveryId: 'om_in_6b',
        conversation: { source: 'lark', externalId: s.ownerExtId },
        sessionId: s.selected,
        prose: 'SECRET_TEXT_FALLBACK_AFTER_230099_REVOKE',
        filledAt: s.h.getNow(),
        bindingId: s.cred.installationId
      })
      let revokedOnInteractive = false
      let textFallbackStartedAfterRevoke = false
      const origSend = LarkRestClient.prototype.sendMessage
      const sendSpy = vi
        .spyOn(LarkRestClient.prototype, 'sendMessage')
        .mockImplementation(async function (this: LarkRestClient, input) {
          try {
            return await origSend.call(this, input)
          } catch (error) {
            if (
              input.msgType === 'interactive' &&
              error instanceof LarkApiError &&
              error.code === 230099
            ) {
              revokedOnInteractive = true
              await s.svc.updateAppMetadata(LARK_APP_ID, { ownerOpenId: undefined })
            } else if (input.msgType === 'text' && revokedOnInteractive) {
              textFallbackStartedAfterRevoke = true
            }
            throw error
          }
        })
      await s.svc.bridge.drainReplies(LARK_APP_ID)
      sendSpy.mockRestore()
      const leakedText = s.server.ops.filter(
        (op) =>
          op.kind === 'send' &&
          op.msgType === 'text' &&
          op.content?.includes('SECRET_TEXT_FALLBACK_AFTER_230099_REVOKE')
      )
      console.log(
        'EVIDENCE_ITEM_6B_TEXT_FALLBACK_230099',
        JSON.stringify({
          revokedOnInteractive,
          textFallbackStartedAfterRevoke,
          leakedFallbackTextSent: leakedText.length > 0
        })
      )
      expect(revokedOnInteractive).toBe(true)
      expect(textFallbackStartedAfterRevoke).toBe(true)
      expect(leakedText).toHaveLength(0)
    }

    {
      const s = await bootScenario('6c_large_answer')
      const largeProse = `SECRET_LARGE_HEADER\n${'A'.repeat(26_000)}`
      await s.h.replyJournal.enqueueFilled!({
        account: larkReplyAccount(LARK_APP_ID, `${LARK_APP_ID}:owner-dm/`),
        deliveryId: 'om_in_6c',
        conversation: { source: 'lark', externalId: s.ownerExtId },
        sessionId: s.selected,
        prose: largeProse,
        filledAt: s.h.getNow(),
        bindingId: s.cred.installationId
      })
      let sendsAtUploadRevoke = -1
      const origUpload = LarkRestClient.prototype.uploadFile
      const upSpy = vi
        .spyOn(LarkRestClient.prototype, 'uploadFile')
        .mockImplementation(async function (this: LarkRestClient, input) {
          sendsAtUploadRevoke = s.server.ops.filter((op) => op.kind === 'send').length
          await s.svc.updateAppMetadata(LARK_APP_ID, { ownerOpenId: undefined })
          return origUpload.call(this, input)
        })
      await s.svc.bridge.drainReplies(LARK_APP_ID)
      upSpy.mockRestore()
      const sentAfterRevoke = s.server.ops.filter((op) => op.kind === 'send')
      console.log(
        'EVIDENCE_ITEM_6C_LARGE_UPLOAD_THEN_SEND',
        JSON.stringify({
          sendsAtUploadRevoke,
          sentAfterRevokeCount: sentAfterRevoke.length,
          sentMsgTypesAfterRevoke: sentAfterRevoke.map((o) => o.msgType)
        })
      )
      expect(sendsAtUploadRevoke).toBe(0)
      expect(sentAfterRevoke).toHaveLength(0)
    }

    {
      const s = await bootScenario('6d_file_drain')
      const clientBefore = s.svc.getRestClient(LARK_APP_ID)
      const origDrain = s.svc.bridge.drainReplies
      let uploadsAtRevoke = -1
      let sendsAtRevoke = -1
      s.svc.bridge.drainReplies = async (id?: string) => {
        uploadsAtRevoke = s.server.uploads.length + s.server.imageUploads.length
        sendsAtRevoke = s.server.ops.filter((op) => op.kind === 'send').length
        await s.svc.updateAppMetadata(LARK_APP_ID, { ownerOpenId: undefined })
        return origDrain(id)
      }
      const res = await s.svc.bridge.sendFiles(s.ownerExtId, 'reply_6d', [
        { path: docFile1, name: 'report1.txt', isImage: false },
        { path: docFile2, name: 'report2.txt', isImage: false }
      ])
      const clientAfter = s.svc.getRestClient(LARK_APP_ID)
      console.log(
        'EVIDENCE_ITEM_6D_FILE_DRAIN_REVOKE',
        JSON.stringify({
          uploadsAtRevoke,
          sendsAtRevoke,
          sameClientIdentityAfterRevoke: clientBefore === clientAfter,
          sendFilesResult: res,
          uploadedFilesAfterRevoke: s.server.uploads.map((u) => u.fileName),
          sentMessagesAfterRevoke: s.server.ops.filter((op) => op.kind === 'send').length
        })
      )
      expect(uploadsAtRevoke).toBe(0)
      expect(sendsAtRevoke).toBe(0)
      expect(clientBefore === clientAfter).toBe(true)
      expect(res).toEqual({ sent: 0, failed: 'pairing_revoked' })
      expect(s.server.ops.filter((op) => op.kind === 'send')).toHaveLength(0)
    }

    {
      const s = await bootScenario('6e_file_between_upload_and_send')
      let sendsAtRevoke = -1
      const origUpload = LarkRestClient.prototype.uploadFile
      const upSpy = vi
        .spyOn(LarkRestClient.prototype, 'uploadFile')
        .mockImplementation(async function (this: LarkRestClient, input) {
          const out = await origUpload.call(this, input)
          sendsAtRevoke = s.server.ops.filter((op) => op.kind === 'send').length
          await s.svc.updateAppMetadata(LARK_APP_ID, { ownerOpenId: undefined })
          return out
        })
      const res = await s.svc.bridge.sendFiles(s.ownerExtId, 'reply_6e', [
        { path: docFile1, name: 'report1.txt', isImage: false }
      ])
      upSpy.mockRestore()
      console.log(
        'EVIDENCE_ITEM_6E_FILE_UPLOAD_THEN_SEND',
        JSON.stringify({
          sendsAtRevoke,
          sendFilesResult: res,
          sentMessagesAfterRevoke: s.server.ops.filter((op) => op.kind === 'send').length
        })
      )
      expect(sendsAtRevoke).toBe(0)
      expect(res).toEqual({ sent: 0, failed: 'pairing_revoked' })
      expect(s.server.ops.filter((op) => op.kind === 'send')).toHaveLength(0)
    }

    {
      const s = await bootScenario('6f_image_to_file_fallback', {
        imageUploadErrors: [{ httpStatus: 400, code: 234001, msg: 'invalid image format' }]
      })
      let fileFallbackEntered = false
      const originalFileUpload = LarkRestClient.prototype.uploadFile
      const fallbackSpy = vi
        .spyOn(LarkRestClient.prototype, 'uploadFile')
        .mockImplementation(function (this: LarkRestClient, input) {
          fileFallbackEntered = true
          return originalFileUpload.call(this, input)
        })
      let fileUploadsAtRevoke = -1
      const origUploadImg = LarkRestClient.prototype.uploadImage
      const imgSpy = vi
        .spyOn(LarkRestClient.prototype, 'uploadImage')
        .mockImplementation(async function (this: LarkRestClient, input) {
          try {
            return await origUploadImg.call(this, input)
          } catch (error) {
            expect(error).toBeInstanceOf(LarkApiError)
            if (!(error instanceof LarkApiError)) {
              throw error
            }
            expect(error.code).toBe(234001)
            fileUploadsAtRevoke = s.server.uploads.length
            await s.svc.updateAppMetadata(LARK_APP_ID, { ownerOpenId: undefined })
            throw error
          }
        })
      const res = await s.svc.bridge.sendFiles(s.ownerExtId, 'reply_6f', [
        { path: imgFile, name: 'diagram.png', isImage: true }
      ])
      imgSpy.mockRestore()
      fallbackSpy.mockRestore()
      expect(fileFallbackEntered).toBe(true)
      console.log(
        'EVIDENCE_ITEM_6F_FILE_IMAGE_TO_FILE_FALLBACK',
        JSON.stringify({
          fileUploadsAtRevoke,
          sendFilesResult: res,
          fallbackFileUploadsAfterRevoke: s.server.uploads.map((u) => u.fileName),
          sentMsgTypesAfterRevoke: s.server.ops
            .filter((op) => op.kind === 'send')
            .map((o) => o.msgType)
        })
      )
      expect(fileUploadsAtRevoke).toBe(0)
      expect(res).toEqual({ sent: 0, failed: 'pairing_revoked' })
      expect(s.server.uploads).toHaveLength(0)
      expect(s.server.ops.filter((op) => op.kind === 'send').map((o) => o.msgType)).toEqual([])
    }

    {
      const s = await bootScenario('6g_revoked_before_entry')
      await s.svc.updateAppMetadata(LARK_APP_ID, { ownerOpenId: undefined })
      await expect(
        s.svc.bridge.sendFiles(s.ownerExtId, 'reply_6g', [
          { path: docFile1, name: 'report1.txt', isImage: false }
        ])
      ).resolves.toEqual({ sent: 0, failed: 'pairing_revoked' })
      expect(s.server.uploads).toHaveLength(0)
      expect(s.server.ops.filter((op) => op.kind === 'send')).toHaveLength(0)
      console.log('EVIDENCE_ITEM_6G_CONTROL_BEFORE_ENTRY', JSON.stringify({ blocked: true }))
    }

    {
      const s = await bootScenario('lifecycle-stop')
      const account = larkReplyAccount(LARK_APP_ID, s.ownerExtId)
      s.stateStore.upsertPendingStatusCard({
        appId: LARK_APP_ID,
        externalId: s.ownerExtId,
        messageId: 'om_status_lifecycle',
        deliveryIds: ['om_lifecycle'],
        createdAt: s.h.getNow()
      })
      await s.h.replyJournal.enqueueFilled!({
        account,
        deliveryId: 'om_lifecycle',
        conversation: { source: 'lark', externalId: s.ownerExtId },
        sessionId: s.selected,
        prose: 'resume after connection stop',
        filledAt: s.h.getNow(),
        bindingId: s.cred.installationId
      })
      const patch = LarkRestClient.prototype.patchCardMessage
      const stopping = vi
        .spyOn(LarkRestClient.prototype, 'patchCardMessage')
        .mockImplementation(async function (this: LarkRestClient, ...args) {
          const result = await patch.apply(this, args)
          s.svc.stop()
          await s.stateStore.flush()
          return result
        })
      await s.svc.bridge.drainReplies()
      stopping.mockRestore()
      expect(s.server.ops.some((op) => op.content?.includes('resume after connection stop'))).toBe(
        false
      )
      expect(await s.h.replyJournal.readOwed(account, null, 50)).toHaveLength(1)
      const resumed = new LarkHostService({
        userDataPath: s.h.dir,
        getBots: () => [s.bot],
        seam: () => s.h.seam,
        host: () => s.h.host,
        ownerDmChats: runtimeLarkOwnerDmChats(s.h.ownerDmRuntime),
        credentialStore: s.credStore,
        stateStore: new LarkStateStore(join(s.h.dir, 'lark-state.json')),
        replyJournal: () => s.h.replyJournal,
        isEnabled: () => true,
        domainOverride: s.server.baseUrl,
        now: s.h.getNow
      })
      cleanups.push(() => resumed.stop())
      await resumed.start()
      await s.server.waitForClient(LARK_APP_ID)
      await resumed.bridge.drainReplies()
      await vi.waitFor(() =>
        expect(
          s.server.ops.filter((op) => op.content?.includes('resume after connection stop'))
        ).toHaveLength(1)
      )
      expect(await s.h.replyJournal.readOwed(account, null, 50)).toEqual([])
    }

    {
      const s = await bootScenario('6i_mention_lookup', {
        chats: [
          {
            chatId: 'oc_owner_item6',
            members: [{ openId: OWNER_OPEN_ID, name: 'Maya' }]
          }
        ]
      })
      await s.h.replyJournal.enqueueFilled!({
        account: larkReplyAccount(LARK_APP_ID, `${LARK_APP_ID}:owner-dm/`),
        deliveryId: 'om_in_6i',
        conversation: { source: 'lark', externalId: s.ownerExtId },
        sessionId: s.selected,
        prose: `Hi <@${OWNER_OPEN_ID}>, SECRET_AFTER_MENTION_LOOKUP_REVOKE`,
        filledAt: s.h.getNow(),
        bindingId: s.cred.installationId
      })
      let sendsAtMentionRevoke = -1
      const origAuthedGet = LarkRestClient.prototype.authedGet
      const getSpy = vi
        .spyOn(LarkRestClient.prototype, 'authedGet')
        .mockImplementation(async function (this: LarkRestClient, path, opts) {
          if (path.includes('/members')) {
            sendsAtMentionRevoke = s.server.ops.filter((op) => op.kind === 'send').length
            await s.svc.updateAppMetadata(LARK_APP_ID, { ownerOpenId: undefined })
          }
          return origAuthedGet.call(this, path, opts)
        })
      await s.svc.bridge.drainReplies(LARK_APP_ID)
      getSpy.mockRestore()
      const leaked = s.server.ops.filter(
        (op) => op.kind === 'send' && op.content?.includes('SECRET_AFTER_MENTION_LOOKUP_REVOKE')
      )
      console.log(
        'EVIDENCE_ITEM_6I_TEXT_MENTION_LOOKUP',
        JSON.stringify({
          sendsAtMentionRevoke,
          leakedAfterMentionLookupRevoke: leaked.length > 0
        })
      )
      expect(sendsAtMentionRevoke).toBe(0)
      expect(leaked).toHaveLength(0)
    }

    {
      const s = await bootScenario('pairing_refusal_copy')
      const upload = LarkRestClient.prototype.uploadFile
      let uploads = 0
      const spy = vi
        .spyOn(LarkRestClient.prototype, 'uploadFile')
        .mockImplementation(async function (this: LarkRestClient, input) {
          const result = await upload.call(this, input)
          if (++uploads === 2) {
            await s.svc.updateAppMetadata(LARK_APP_ID, { ownerOpenId: undefined })
          }
          return result
        })
      let posted = -1
      const send = () =>
        sendLocalFiles({
          runtime: { parts: { bots: { larkHost: s.svc } } },
          journal: s.h.replyJournal,
          paneKey: `chat:${s.selected}`,
          replyId: 'pairing_copy',
          target: { key: { source: 'lark', externalId: s.ownerExtId }, turnId: 1 },
          files: [
            { path: docFile1, name: 'report1.txt' },
            { path: docFile2, name: 'report2.txt' }
          ],
          onSent: async (count) => {
            posted = count
          }
        })
      const result = await send().catch((error: unknown) => error)
      spy.mockRestore()
      expect(result).toBeInstanceOf(ConnectorActError)
      expect(result).toMatchObject({ code: 'connector_refused' })
      if (!(result instanceof ConnectorActError)) {
        throw new Error('expected file refusal')
      }
      expect(result.message).toContain('owner pairing')
      expect(result.message).toContain('do not retry')
      expect(result.message).toContain('Already posted: report1.txt')
      expect(result.message).not.toContain('file permissions')
      expect(posted).toBe(1)
      expect(s.server.ops.filter((op) => op.kind === 'send')).toHaveLength(1)
      await expect(send()).rejects.toMatchObject({ code: 'connector_refused' })
      expect(posted).toBe(0)
      expect(s.server.ops.filter((op) => op.kind === 'send')).toHaveLength(1)
    }

    {
      const s = await bootScenario('real_file_permission', {
        sendErrors: [{ msgType: 'file', httpStatus: 400, code: 99991668, msg: 'permission denied' }]
      })
      const delivery = s.svc.bridge.sendFiles(s.ownerExtId, 'permission_control', [
        { path: docFile1, name: 'report1.txt', isImage: false }
      ])
      await expect(delivery).resolves.toEqual({ sent: 0, failed: 'permission' })
    }
  })
})
