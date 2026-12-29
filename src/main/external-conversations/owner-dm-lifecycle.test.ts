import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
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
  MEMBER_OPEN_ID,
  LARK_APP_ID,
  OWNER_OPEN_ID,
  BOT_OPEN_ID,
  makeScoutBot,
  ownerDmRegressionContext
} from './owner-dm-regression.test-fixture'

import { LarkOwnerDmRoutingStore } from '../lark/lark-owner-dm-routing-store'
import { LarkOutboxRetry } from '../lark/lark-outbox-retry'
import { larkConversationExternalId } from '../lark/lark-message-text'
import { larkOwnerDmContainer } from '../lark/lark-owner-dm-key'

describe('owner routing lifecycle integrity', () => {
  const { cleanups } = ownerDmRegressionContext()
  async function bootLarkEnv(
    name: string,
    options: {
      ownerOpenId?: string
      canSendReplies?: boolean
      connectRetryBaseMs?: number
      outboxRetryBaseMs?: number
      serverOverrides?: Partial<Parameters<FakeLarkServer['registerApp']>[0]>
      autoStart?: boolean
    } = {}
  ) {
    const ownerOpenId = 'ownerOpenId' in options ? options.ownerOpenId : OWNER_OPEN_ID
    const bot = makeScoutBot([
      { id: MEMBER_OPEN_ID, name: 'Member', source: 'lark', workspaceId: LARK_APP_ID }
    ])
    bot.chatSessionId = HOME_CHAT_ID
    bot.larkApps = [
      {
        appId: LARK_APP_ID,
        region: 'lark',
        ...(ownerOpenId ? { ownerOpenId } : {})
      }
    ]
    let active: LarkHostService | null = null
    const h = createRealSeamHarness(bot, () => active?.repliesFilled())
    cleanups.push(() => h.close(), h.installChatHost())
    const selected = testOrcaSessionId('00000901')
    h.addOwnerChat(selected)

    const server = new FakeLarkServer()
    server.registerApp({
      appId: LARK_APP_ID,
      appSecret: `sec_r2_${name}`,
      botOpenId: BOT_OPEN_ID,
      botName: 'ReproScout',
      ...options.serverOverrides
    })
    await server.start()
    cleanups.push(() => server.close())

    const credPath = join(h.dir, 'apps.enc')
    const statePath = join(h.dir, 'lark-state.json')
    const credStore = new LarkCredentialStore(credPath)
    const savedCred = await credStore.saveApp({
      appId: LARK_APP_ID,
      appSecret: `sec_r2_${name}`,
      region: 'lark',
      botId: bot.id,
      ...(ownerOpenId ? { ownerOpenId } : {}),
      botOpenId: BOT_OPEN_ID,
      botName: 'ReproScout',
      ...(options.canSendReplies !== undefined ? { canSendReplies: options.canSendReplies } : {})
    })
    const stateStore = new LarkStateStore(statePath)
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
      connectRetryBaseMs: options.connectRetryBaseMs ?? 30,
      outboxRetryBaseMs: options.outboxRetryBaseMs ?? 20,
      now: h.getNow
    })
    cleanups.push(() => active?.stop())
    if (options.autoStart !== false) {
      await active.start()
      await server.waitForClient(LARK_APP_ID)
    }
    return {
      bot,
      h,
      selected,
      server,
      credPath,
      statePath,
      credStore,
      stateStore,
      svc: active,
      savedCred
    }
  }

  it('retries credential reads before cache initialization', async () => {
    const s = await bootLarkEnv('initial_retry', { autoStart: false })
    vi.spyOn(s.credStore, 'getApp').mockRejectedValueOnce(new Error('transient read'))
    await s.svc.start()
    expect(s.svc.getRestClient(LARK_APP_ID)).toBeNull()
    await vi.waitFor(() => expect(s.svc.getRestClient(LARK_APP_ID)).not.toBeNull())
    await s.server.waitForClient(LARK_APP_ID)
  })

  it.each(['disconnect', 'forget'] as const)(
    'fences pending connections during %s',
    async (action) => {
      const s = await bootLarkEnv(action)
      const entered = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      const save = LarkOwnerDmRoutingStore.prototype.save
      vi.spyOn(LarkOwnerDmRoutingStore.prototype, 'save').mockImplementationOnce(async function (
        this: LarkOwnerDmRoutingStore,
        app
      ) {
        entered.resolve()
        await release.promise
        return save.call(this, app)
      })
      const connecting = s.svc.connectAppWithRetry(s.savedCred)
      await entered.promise
      const deleting =
        action === 'forget'
          ? s.svc.forgetBot(s.bot.id)
          : s.svc.disconnectApp(LARK_APP_ID, { deleteCredentials: true })
      expect(s.svc.getRestClient(LARK_APP_ID)).toBeNull()
      release.resolve()
      expect(await connecting).toBe(false)
      await deleting
      expect(await s.credStore.getApp(LARK_APP_ID)).toBeNull()
      expect(s.svc.getRestClient(LARK_APP_ID)).toBeNull()
      expect(s.svc.wsManager.getConnectionState(LARK_APP_ID)).toBe('disconnected')
      expect(await new LarkOwnerDmRoutingStore(s.credPath).restore(s.savedCred)).toEqual(
        s.savedCred
      )
    }
  )

  it('keeps committed pairing state live when auxiliary persistence fails', async () => {
    const s = await bootLarkEnv('metadata')
    vi.spyOn(LarkOwnerDmRoutingStore.prototype, 'save').mockRejectedValue(
      new Error('auxiliary write')
    )
    await s.svc.ownerDmSettings(s.bot.id, LARK_APP_ID, { mode: 'home' })
    expect((await s.svc.ownerDmSettings(s.bot.id, LARK_APP_ID)).selection).toEqual({ mode: 'home' })
    const before = (await s.credStore.getApp(LARK_APP_ID))!
    const unpaired = await s.svc.updateAppMetadata(LARK_APP_ID, { ownerOpenId: undefined })
    expect(unpaired?.ownerOpenId).toBeUndefined()
    expect(unpaired?.ownerDmBindingId).not.toBe(before.ownerDmBindingId)
    await expect(s.svc.ownerDmSettings(s.bot.id, LARK_APP_ID)).rejects.toThrow(
      'owner_dm_pairing_required'
    )
    const stripped = { ...before, ownerDmBindingId: undefined }
    expect(await new LarkOwnerDmRoutingStore(s.credPath).restore(stripped)).toEqual(stripped)
  })

  it('rejects updates if old recovery state cannot be invalidated', async () => {
    const s = await bootLarkEnv('invalidation')
    const before = await s.credStore.getApp(LARK_APP_ID)
    vi.spyOn(LarkOwnerDmRoutingStore.prototype, 'remove').mockRejectedValue(
      new Error('cannot invalidate')
    )
    await expect(s.svc.updateAppMetadata(LARK_APP_ID, { ownerOpenId: undefined })).rejects.toThrow(
      'cannot invalidate'
    )
    expect(await s.credStore.getApp(LARK_APP_ID)).toEqual(before)
    await expect(s.svc.ownerDmSettings(s.bot.id, LARK_APP_ID)).resolves.toBeDefined()
    await expect(
      s.svc.updateAppMetadata(LARK_APP_ID, { canSendReplies: false })
    ).resolves.toMatchObject({ canSendReplies: false })
  })

  it('starts ordinary connections without a recovery write', async () => {
    const s = await bootLarkEnv('ordinary', { ownerOpenId: undefined, autoStart: false })
    const save = vi
      .spyOn(LarkOwnerDmRoutingStore.prototype, 'save')
      .mockRejectedValue(new Error('read only'))
    await s.svc.start()
    await s.server.waitForClient(LARK_APP_ID)
    expect(save).not.toHaveBeenCalled()
    expect(s.svc.getRestClient(LARK_APP_ID)).not.toBeNull()
  })

  it('preserves bidirectional backoff across an empty sibling queue', async () => {
    const runBackoffCase = async (
      name: string,
      opts: {
        failDefault: boolean
        failOwner: boolean
        err: { httpStatus: number; code: number; msg: string }
      }
    ) => {
      const s = await bootLarkEnv(`inline4_${name}`, {
        outboxRetryBaseMs: 25,
        serverOverrides: {
          sendErrors: Array.from({ length: 20 }, () => ({ ...opts.err }))
        }
      })
      const ownerExtId = larkConversationExternalId(
        LARK_APP_ID,
        larkOwnerDmContainer({
          pairingId: s.savedCred.ownerDmBindingId ?? s.savedCred.installationId!,
          installationId: s.savedCred.installationId!,
          ownerOpenId: OWNER_OPEN_ID,
          chatId: 'oc_owner_backoff',
          sessionId: s.selected
        })
      )
      const memberExtId = larkConversationExternalId(LARK_APP_ID, 'oc_member_backoff')
      if (opts.failDefault) {
        await s.h.replyJournal.enqueueFilled!({
          account: `lark:${LARK_APP_ID}`,
          deliveryId: `d_default_${name}`,
          conversation: { source: 'lark', externalId: memberExtId },
          sessionId: HOME_CHAT_ID,
          prose: 'member refused reply',
          filledAt: s.h.getNow(),
          bindingId: s.savedCred.installationId
        })
      }
      if (opts.failOwner) {
        await s.h.replyJournal.enqueueFilled!({
          account: `lark-owner-dm:${LARK_APP_ID}`,
          deliveryId: `d_owner_${name}`,
          conversation: { source: 'lark', externalId: ownerExtId },
          sessionId: s.selected,
          prose: 'owner refused reply',
          filledAt: s.h.getNow(),
          bindingId: s.savedCred.installationId
        })
      }
      const armedDelays: number[] = []
      let noteAllSentCount = 0
      const origArm = LarkOutboxRetry.prototype.arm
      const origNoteAllSent = LarkOutboxRetry.prototype.noteAllSent
      const armSpy = vi.spyOn(LarkOutboxRetry.prototype, 'arm').mockImplementation(function (
        this: LarkOutboxRetry,
        appId,
        delayMs,
        onFire
      ) {
        armedDelays.push(delayMs)
        return origArm.call(this, appId, delayMs, onFire)
      })
      const noteSpy = vi
        .spyOn(LarkOutboxRetry.prototype, 'noteAllSent')
        .mockImplementation(function (this: LarkOutboxRetry, appId) {
          noteAllSentCount += 1
          return origNoteAllSent.call(this, appId)
        })
      await s.svc.bridge.drainReplies(LARK_APP_ID)
      const needed = opts.failDefault && opts.failOwner ? 5 : 4
      await vi.waitFor(() => expect(armedDelays.length).toBeGreaterThanOrEqual(needed), {
        timeout: 4_000
      })
      s.svc.stop()
      armSpy.mockRestore()
      noteSpy.mockRestore()
      return { delays: armedDelays.slice(0, needed), noteAllSentCount }
    }

    const lastingRefusal = { httpStatus: 400, code: 99991668, msg: 'refused lasting' }
    const transientError = { httpStatus: 500, code: 500000, msg: 'server error' }

    const defaultFailOwnerEmpty = await runBackoffCase('def_fail', {
      failDefault: true,
      failOwner: false,
      err: lastingRefusal
    })
    const ownerFailDefaultEmpty = await runBackoffCase('own_fail', {
      failDefault: false,
      failOwner: true,
      err: lastingRefusal
    })
    const bothFailControl = await runBackoffCase('both_fail', {
      failDefault: true,
      failOwner: true,
      err: lastingRefusal
    })
    const transientDefaultFail = await runBackoffCase('transient', {
      failDefault: true,
      failOwner: false,
      err: transientError
    })

    console.log(
      'EVIDENCE_R2_6_INLINE4_BACKOFF',
      JSON.stringify({
        defaultFailOwnerEmpty,
        ownerFailDefaultEmpty,
        bothFailControl,
        transientDefaultFail
      })
    )

    expect(defaultFailOwnerEmpty.delays).toEqual([25, 50, 100, 200])
    expect(ownerFailDefaultEmpty.delays).toEqual([25, 50, 100, 200])
    expect(transientDefaultFail.delays).toEqual([25, 50, 100, 200])
    expect(bothFailControl.delays).toEqual([25, 50, 100, 200, 400])
    expect(bothFailControl.noteAllSentCount).toBe(0)
  })
})
