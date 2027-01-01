import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BOT_MAX_CONNECTOR_WORKSPACES } from '#shared/bots/core/bot-record-schemas'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import { wecomConversationExternalId } from '#shared/connectors/wecom-addressing'
import { forgetDeletedBot } from '../runtime/agent-session/bots/bot-removal'
import {
  HarnessTransport,
  setupWeComTestLifecycle,
  waitForCondition
} from './__tests__/wecom-test-harness'
import { moveWeComGrants, wecomLinkEdit } from './wecom-link-record'
import { WeComCredentialStore } from './wecom-credential-store'
import { WeComStateStore } from './wecom-state-store'
import { WeComHostService } from './wecom-host-service'
import type { WeComTransportFactory } from './wecom-transport'
import { sendWeComFiles } from './wecom-outbound-files'
import { WeComBridge } from './wecom-bridge'
import { publishWeComPrompt } from './wecom-prompt-publish'
import { finalizeWeComReplacement } from './wecom-replacement'
import { teammateAgentRefusal } from '../bots/team-share/teammate-call-admission'
import { updateBot as updateBotRpc } from '../runtime/rpc/methods/bots-update'

const { tempDir, makeHarness } = setupWeComTestLifecycle()

const markdownContent = (body: Record<string, unknown>): string => {
  const md = body.markdown
  return md && typeof md === 'object' && 'content' in md ? String(md.content) : ''
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('WeCom CodeRabbit review repairs', () => {
  it('cleans persisted WeCom credentials and progress via forgetDeletedBot when wecomHost is null', async () => {
    const dir = tempDir()
    const credPath = join(dir, 'wecom', 'bots.enc')
    const store = new WeComCredentialStore(credPath)
    await store.saveBot({
      botWid: 'ww_orphan_off',
      botId: 'bot-deleted-1',
      secret: 's',
      ownerUserId: 'u-owner'
    })
    await store.saveBot({
      botWid: 'ww_other_bot',
      botId: 'bot-survives',
      secret: 's2'
    })
    const stateStore = new WeComStateStore(join(dir, 'wecom', 'state.json'))
    await stateStore.saveReplyProgress('ww_orphan_off', 'k', { chunksSent: 3, posted: false })

    await forgetDeletedBot(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial deps stub exercising only forgetDeletedBot's collaborator calls
      {
        host: { service: {}, botShareDevices: null },
        workspaceRemoval: () => ({
          teammateWorkspaceEnding: { endUnshared: async () => undefined }
        })
      } as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial leftovers stub exercising only messaging.wecomHost paths
      {
        bots: {
          memory: { removed: () => undefined },
          slackIcons: { forget: async () => undefined }
        },
        shares: { picks: async () => ({ forget: () => undefined }) },
        lookAround: { forget: () => undefined },
        unsettledSessions: { forget: () => undefined },
        work: {
          botWork: { forgetBot: async () => undefined },
          botItems: { forgetBot: async () => undefined }
        },
        wishes: { forget: async () => undefined },
        messaging: {
          telegramHost: null,
          telegramHostLifecycle: null,
          larkHost: null,
          larkHostLifecycle: null,
          wecomHost: null,
          wecomHostLifecycle: { credentialFilePath: () => credPath }
        }
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial deps stub exercising only forgetDeletedBot's collaborator calls
      } as never,
      'bot-deleted-1'
    )
    expect(await store.getBot('ww_orphan_off')).toBeNull()
    expect(await store.getBot('ww_other_bot')).not.toBeNull()
    const freshState = new WeComStateStore(join(dir, 'wecom', 'state.json'))
    await freshState.load()
    expect(await freshState.listReplyProgress('ww_orphan_off')).toEqual({})
  })

  it('propagates unreadable credentials from start() so overwrite recovery can trigger', async () => {
    const dir = tempDir()
    const credPath = join(dir, 'wecom', 'bots.enc')
    const store = new WeComCredentialStore(credPath)
    await store.saveBot({ botWid: 'ww_enc', botId: 'b1', secret: 's' })
    writeFileSync(credPath, Buffer.from('corrupted-not-json-payload'))

    const host = new WeComHostService({
      credentialStore: store,
      getBots: () => [],
      updateBot: async () => undefined,
      seam: () => null,
      host: () => ({}),
      isEnabled: () => true
    })
    await expect(host.start()).rejects.toThrow()
    await host.stop()
  })

  it('rolls back a failed credential update without discarding owed replies or reply progress', async () => {
    const h = makeHarness({ connectTimeoutMs: 60 })
    const externalId = wecomConversationExternalId({
      botWid: h.botWid,
      chatId: 'u-owner',
      kind: 'dm'
    })
    await h.service.attachBot({
      botWid: h.botWid,
      botId: h.botId,
      secret: 'good-secret',
      ownerUserId: 'u-owner'
    })
    await h.stateStore.saveReplyProgress(h.botWid, 'k1', { chunksSent: 2, posted: false })
    h.journal.rows.push({
      account: `wecom:${h.botWid}`,
      deliveryId: 'owed-1',
      conversation: { source: 'wecom', externalId },
      sessionId: 's1',
      epoch: 'e1',
      messageId: 'm1',
      queued: false,
      fill: { outcome: 'answered', prose: 'pending reply', answerDeliveryId: 'd1', filledAt: 1 }
    })

    h.setAutoReady(() => false)
    const res = await h.service.connectWithCredentials({
      botId: h.botId,
      botWid: h.botWid,
      secret: 'bad-secret'
    })
    expect(res.status).toBe('auth_error')
    expect((await h.store.getBot(h.botWid))?.secret).toBe('good-secret')
    expect((await h.stateStore.listReplyProgress(h.botWid))['k1']?.chunksSent).toBe(2)
    expect(h.journal.discarded).not.toContain(`wecom:${h.botWid}`)
  })

  it('serializes concurrent connects for one botWid so two bots cannot both claim the link', async () => {
    const other = makeTestBot({ id: 'bot-other', wecomBots: [] })
    const h = makeHarness({ seedLinks: [] })
    h.bots.push(other)
    const [r1, r2] = await Promise.all([
      h.service.connectWithCredentials({ botId: h.botId, botWid: 'ww_race_wid', secret: 's1' }),
      h.service.connectWithCredentials({ botId: other.id, botWid: 'ww_race_wid', secret: 's2' })
    ])
    const winners = [r1, r2].filter((r) => r.status === 'pending_claim' || r.status === 'connected')
    const losers = [r1, r2].filter(
      (r) => r.status === 'auth_error' && r.error === 'wecom_bot_id_in_use'
    )
    expect(winners.length).toBe(1)
    expect(losers.length).toBe(1)
    const allLinkedWids = h.bots.flatMap((b) => (b.wecomBots ?? []).map((w) => w.wecomBotId))
    expect(allLinkedWids.filter((id) => id === 'ww_race_wid')).toHaveLength(1)
  })

  it('allows replacement with all 8 slots full and preserves grants on same-ID replacement', async () => {
    const oldWid = 'ww_old_full'
    const links = Array.from({ length: BOT_MAX_CONNECTOR_WORKSPACES }, (_, i) => ({
      wecomBotId: i === 0 ? oldWid : `ww_fill_${i}`
    }))
    const h = makeHarness({
      seedLinks: links,
      members: [
        { id: 'm1', name: 'M1', source: 'wecom', workspaceId: oldWid },
        { id: 'g1', name: 'G1', source: 'wecom', workspaceId: oldWid, kind: 'group' }
      ]
    })
    const res = await h.service.connectWithCredentials({
      botId: h.botId,
      botWid: 'ww_new_replacement',
      secret: 'new-s',
      replaceBotWid: oldWid
    })
    expect(res.status).toBe('pending_claim')
    if (res.status !== 'pending_claim') {
      return
    }
    expect(h.bot.wecomBots?.some((w) => w.wecomBotId === oldWid)).toBe(true)
    expect(h.bot.wecomBots?.length).toBe(BOT_MAX_CONNECTOR_WORKSPACES)

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: WeComHostService created with HarnessTransport factory in this harness, narrowing test handle back
    const newTransport = h.service.getTransport('ww_new_replacement') as HarnessTransport
    newTransport.simulateInbound({
      msgid: 'm-claim-8slots',
      aibotid: 'ww_new_replacement',
      chattype: 'single',
      from: { userid: 'u-owner-new' },
      msgtype: 'text',
      text: { content: res.code }
    })
    await waitForCondition(() => !(h.bot.wecomBots ?? []).some((w) => w.wecomBotId === oldWid))
    expect(h.bot.wecomBots?.some((w) => w.wecomBotId === 'ww_new_replacement')).toBe(true)
    expect(h.bot.wecomBots?.length).toBe(BOT_MAX_CONNECTOR_WORKSPACES)
    expect(
      h.bot.members.filter((m) => m.workspaceId === 'ww_new_replacement').map((m) => m.id)
    ).toEqual(['m1', 'g1'])

    const sameIdEdit = wecomLinkEdit(
      { ...h.bot, members: h.bot.members },
      { wecomBotId: 'ww_new_replacement' },
      'ww_new_replacement'
    )
    expect(sameIdEdit?.members).toHaveLength(2)
    expect(moveWeComGrants(h.bot.members, 'ww_new_replacement', 'ww_new_replacement')).toHaveLength(
      2
    )
  })

  it('keeps old installation and pending replacement when updateBot rejects during finalize', async () => {
    const oldWid = 'ww_old_keep'
    const newWid = 'ww_new_fail_final'
    const h = makeHarness({
      botWid: oldWid,
      seedLinks: [{ wecomBotId: oldWid }],
      members: [{ id: 'm1', name: 'M1', source: 'wecom', workspaceId: oldWid }]
    })
    await h.service.attachBot({
      botWid: oldWid,
      botId: h.botId,
      secret: 'old-s',
      ownerUserId: 'u-old'
    })
    const res = await h.service.connectWithCredentials({
      botId: h.botId,
      botWid: newWid,
      secret: 'new-s',
      replaceBotWid: oldWid
    })
    expect(res.status).toBe('pending_claim')
    if (res.status !== 'pending_claim') {
      return
    }

    let failWrite = true
    const failingUpdate = h.service.deps.updateBot
    h.service.deps.updateBot = async (id, updater) => {
      const saved = h.bots.find((b) => b.id === id)!
      const patch = updater(saved)
      if (failWrite && patch.wecomBots && !patch.wecomBots.some((w) => w.wecomBotId === oldWid)) {
        throw new Error('simulated disk write failure')
      }
      return failingUpdate(id, updater)
    }
    // Trigger finalizeWeComReplacement directly through a claim of a persisted owner credential.
    await h.store.updateBot(newWid, { ownerUserId: 'u-new' })
    const storedNew = (await h.store.getBot(newWid))!
    h.service.credentialsCache.set(newWid, storedNew)
    await finalizeWeComReplacement(h.service, h.botId, newWid)
    expect(await h.service.getCredential(oldWid)).not.toBeNull()
    expect(h.service.pendingReplacements.get(newWid)).toBe(oldWid)
    expect(h.bot.wecomBots?.some((w) => w.wecomBotId === oldWid)).toBe(true)

    failWrite = false
    await h.service.stop()
    await h.service.start()
    await vi.waitFor(() => expect(h.service.pendingReplacements.has(newWid)).toBe(false))
    expect(await h.service.getCredential(oldWid)).toBeNull()
  })

  it('retries old credential cleanup when ownership lookup fails during finalize', async () => {
    vi.useFakeTimers()
    try {
      const oldWid = 'ww_old_lookup_retry'
      const newWid = 'ww_new_lookup_retry'
      const h = makeHarness({
        botWid: oldWid,
        seedLinks: [{ wecomBotId: oldWid }]
      })
      await h.service.attachBot({
        botWid: oldWid,
        botId: h.botId,
        secret: 'old-s',
        ownerUserId: 'u-old'
      })
      const res = await h.service.connectWithCredentials({
        botId: h.botId,
        botWid: newWid,
        secret: 'new-s',
        replaceBotWid: oldWid
      })
      expect(res.status).toBe('pending_claim')
      await h.store.updateBot(newWid, { ownerUserId: 'u-new' })
      h.service.credentialsCache.set(newWid, (await h.store.getBot(newWid))!)

      const origGetBot = h.service.credentialStore.getBot.bind(h.service.credentialStore)
      let failLookup = true
      vi.spyOn(h.service.credentialStore, 'getBot').mockImplementation((wid) => {
        if (wid === oldWid && failLookup) {
          return Promise.reject(new Error('simulated credential read failure'))
        }
        return origGetBot(wid)
      })

      await finalizeWeComReplacement(h.service, h.botId, newWid)
      expect(h.bot.wecomBots?.some((w) => w.wecomBotId === newWid)).toBe(true)
      expect((await origGetBot(newWid))?.replaceBotWid).toBeUndefined()
      expect(h.service.pendingReplacements.get(newWid)).toBe(oldWid)
      expect(h.service.replacementTimers.has(newWid)).toBe(true)
      expect(await origGetBot(oldWid)).not.toBeNull()

      failLookup = false
      await vi.waitFor(
        () => {
          expect(h.service.pendingReplacements.has(newWid)).toBe(false)
        },
        { timeout: 10_000 }
      )
      expect(h.service.replacementTimers.has(newWid)).toBe(false)
      expect(await origGetBot(oldWid)).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('persists pending replacement intent across a restart before claim completes', async () => {
    const oldWid = 'ww_restart_old'
    const newWid = 'ww_restart_new'
    const h = makeHarness({
      seedLinks: [{ wecomBotId: oldWid }],
      botWid: oldWid
    })
    await h.service.attachBot({ botWid: oldWid, botId: h.botId, secret: 'a', ownerUserId: 'u-old' })
    await h.service.connectWithCredentials({
      botId: h.botId,
      botWid: newWid,
      secret: 'b',
      replaceBotWid: oldWid
    })
    expect((await h.store.getBot(newWid))?.replaceBotWid).toBe(oldWid)
    await h.service.stop()

    const restarted = new WeComHostService(
      {
        credentialStore: h.store,
        getBots: () => h.bots,
        updateBot: h.service.deps.updateBot,
        seam: () => null,
        host: () => ({}),
        isEnabled: () => true,
        transportFactory: h.service.deps.transportFactory
      },
      { stateStore: h.stateStore }
    )
    await restarted.start()
    expect(restarted.pendingReplacements.get(newWid)).toBe(oldWid)
    await restarted.stop()
  })

  it('reconnects an unclaimed staged replacement on startup after restart', async () => {
    const oldWid = 'ww_startup_old'
    const newWid = 'ww_startup_new'
    const links = Array.from({ length: BOT_MAX_CONNECTOR_WORKSPACES }, (_, i) => ({
      wecomBotId: i === 0 ? oldWid : `ww_startup_fill_${i}`
    }))
    const h = makeHarness({ seedLinks: links, botWid: oldWid })
    await h.service.attachBot({ botWid: oldWid, botId: h.botId, secret: 'old', ownerUserId: 'u1' })
    const staged = await h.service.connectWithCredentials({
      botId: h.botId,
      botWid: newWid,
      secret: 'new-secret',
      replaceBotWid: oldWid
    })
    expect(staged.status).toBe('pending_claim')
    expect(h.bot.wecomBots?.some((w) => w.wecomBotId === newWid)).toBe(false)
    await h.service.stop()

    const restarted = new WeComHostService(
      {
        credentialStore: h.store,
        getBots: () => h.bots,
        updateBot: h.service.deps.updateBot,
        seam: () => null,
        host: () => ({}),
        isEnabled: () => true,
        transportFactory: h.service.deps.transportFactory
      },
      { stateStore: h.stateStore, connectTimeoutMs: 150 }
    )
    try {
      await restarted.start()
      const entry = restarted.managed.get(newWid)
      expect(entry).toBeDefined()
      expect(entry?.transport.state).toBe('connected')
      expect(restarted.pendingReplacements.get(newWid)).toBe(oldWid)
    } finally {
      await restarted.stop()
    }
  })

  it('restores previous credential, pending replacement map, and does not reconnect after stop() during rollback', async () => {
    const oldWid = 'ww_rb_old'
    const newWid = 'ww_rb_new'
    const h = makeHarness({ seedLinks: [{ wecomBotId: oldWid }], botWid: oldWid })
    await h.service.attachBot({
      botWid: oldWid,
      botId: h.botId,
      secret: 'good-old',
      ownerUserId: 'u-old'
    })
    // Pre-existing staged replacement on newWid before re-running connect with a failing secret.
    await h.store.saveBot({
      botWid: newWid,
      botId: h.botId,
      secret: 'staged-secret',
      replaceBotWid: oldWid
    })
    h.service.pendingReplacements.set(newWid, oldWid)

    h.setAutoReady(() => false)
    const timedOut = await h.service.connectWithCredentials({
      botId: h.botId,
      botWid: newWid,
      secret: 'bad-candidate',
      replaceBotWid: oldWid
    })
    expect(timedOut.status).toBe('auth_error')
    expect(h.service.pendingReplacements.get(newWid)).toBe(oldWid)
    expect((await h.store.getBot(newWid))?.replaceBotWid).toBe(oldWid)
    expect((await h.store.getBot(newWid))?.secret).toBe('staged-secret')

    // Now stop() while an existing account waits for first connect outcome: timeout rollback must not reconnect.
    h.setAutoReady(() => false)
    const connecting = h.service.connectWithCredentials({
      botId: h.botId,
      botWid: oldWid,
      secret: 'new-secret-during-stop'
    })
    await vi.waitFor(() =>
      expect(h.service.managed.get(oldWid)?.cred.secret).toBe('new-secret-during-stop')
    )
    await h.service.stop()
    const stoppedResult = await connecting
    expect(stoppedResult.status).toBe('auth_error')
    expect(h.service.managed.size).toBe(0)
    expect((await h.store.getBot(oldWid))?.secret).toBe('good-old')
  })

  it('restores the previous credential when candidate ensureManaged rejects during stop()', async () => {
    const dir = tempDir()
    const store = new WeComCredentialStore(join(dir, 'bots.enc'))
    await store.saveBot({ botWid: 'ww_gate_prev', botId: 'b-gate', secret: 'original-good' })
    const factoryGate = Promise.withResolvers<WeComTransportFactory>()
    const factoryRequested = Promise.withResolvers<void>()
    const host = new WeComHostService(
      {
        credentialStore: store,
        getBots: () => [],
        updateBot: async () => undefined,
        seam: () => null,
        host: () => ({}),
        isEnabled: () => true
      },
      {
        loadTransportFactory: () => {
          factoryRequested.resolve()
          return factoryGate.promise
        }
      }
    )
    try {
      await host.start()
      const pending = host
        .connectWithCredentials({
          botId: 'b-gate',
          botWid: 'ww_gate_prev',
          secret: 'candidate-bad'
        })
        .catch((e: unknown) => String(e))
      await factoryRequested.promise
      await host.stop()
      factoryGate.resolve((o, cb) => new HarnessTransport(o, cb, () => true))
      await pending
      expect((await store.getBot('ww_gate_prev'))?.secret).toBe('original-good')
      expect(host.managed.size).toBe(0)
    } finally {
      await host.stop()
    }
  })

  it('never detaches old BotID in finalize when it now belongs to another bot', async () => {
    const oldWid = 'ww_owned_later'
    const newWid = 'ww_finalizer_new'
    const botB = makeTestBot({
      id: 'bot-b-owner',
      wecomBots: [{ wecomBotId: oldWid, botName: 'BotB' }]
    })
    const h = makeHarness({ seedLinks: [], botWid: newWid })
    h.bots.push(botB)
    await h.service.attachBot({ botWid: oldWid, botId: botB.id, secret: 'bot-b-secret' })
    await h.store.saveBot({
      botWid: newWid,
      botId: h.botId,
      secret: 'n-secret',
      ownerUserId: 'u-owner',
      replaceBotWid: oldWid
    })
    const cached = (await h.store.getBot(newWid))!
    h.service.credentialsCache.set(newWid, cached)
    h.service.pendingReplacements.set(newWid, oldWid)

    // Bot A has no link to oldWid; finalize considers swap committed only if newWid is linked to A.
    // Give bot A the link to simulate post-pairing swap, while oldWid's credential already moved to bot B.
    h.bot.wecomBots = [{ wecomBotId: newWid, ownerWeComUserId: 'u-owner' }]

    await finalizeWeComReplacement(h.service, h.botId, newWid)

    expect(await h.service.getCredential(oldWid)).not.toBeNull()
    expect(h.bot.wecomBots?.some((w) => w.wecomBotId === newWid)).toBe(true)
    expect((await h.store.getBot(oldWid))?.botId).toBe(botB.id)
    expect((await h.store.getBot(oldWid))?.secret).toBe('bot-b-secret')
  })

  it('does not install a transport when stop() runs while the transport factory is pending', async () => {
    const factoryGate = Promise.withResolvers<WeComTransportFactory>()
    const made: HarnessTransport[] = []
    const factory: WeComTransportFactory = (o, cb) => {
      const t = new HarnessTransport(o, cb, () => true)
      made.push(t)
      return t
    }
    const factoryRequested = Promise.withResolvers<void>()
    const host = new WeComHostService(
      {
        getBots: () => [],
        updateBot: async () => undefined,
        seam: () => null,
        host: () => ({}),
        isEnabled: () => true
      },
      {
        loadTransportFactory: () => {
          factoryRequested.resolve()
          return factoryGate.promise
        }
      }
    )
    const pending = host
      .connectWithCredentials({ botId: 'b1', botWid: 'ww_stop_mid_connect', secret: 's' })
      .catch(() => ({ status: 'auth_error', error: 'thrown' }) as const)
    await factoryRequested.promise
    await host.stop()
    factoryGate.resolve(factory)
    await pending
    expect(host.managed.has('ww_stop_mid_connect')).toBe(false)
    expect(made).toHaveLength(0)
  })

  it('writes state atomically via temp + rename without leaving partial or temp files', async () => {
    const dir = tempDir()
    const filePath = join(dir, 'state.json')
    const store = new WeComStateStore(filePath)
    await store.saveReplyProgress('w1', 'k', { chunksSent: 4, posted: false })
    await store.noteUser('w1', 'u2')
    const fresh = new WeComStateStore(filePath)
    await fresh.load()
    expect((await fresh.listReplyProgress('w1'))['k']?.chunksSent).toBe(4)
    expect(readdirSync(dir).filter((n) => n.endsWith('.tmp'))).toEqual([])
    expect(readFileSync(filePath, 'utf8')).toContain('u2')
  })

  it('sends a notice when deliverLocalMessage throws on an admitted message', async () => {
    const h = makeHarness()
    await h.service.attachBot({
      botWid: h.botWid,
      botId: h.botId,
      secret: 's',
      ownerUserId: 'u-owner'
    })
    const brokenSeam = {
      linkedChat: () => null,
      start: async () => {
        throw new Error('writer crashed')
      },
      send: async () => ({ outcome: 'accepted' as const }),
      answer: async () => ({ outcome: 'accepted' as const }),
      promptShown: () => undefined
    }
    const bridge = new WeComBridge({
      getBots: () => h.bots,
      getCredential: (id) => h.service.credentialsCache.get(id),
      updateCredential: async () => null,
      getTransport: () => h.service.getTransport(h.botWid),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial seam stub exercising deliverLocalMessage's start rejection path
      seam: () => brokenSeam as never,
      host: () => ({}),
      stateStore: h.stateStore,
      pairing: {
        ensure: (id) => h.service.pairing.ensure(id),
        matches: (id, t) => h.service.pairing.matches(id, t),
        clear: (id) => h.service.pairing.clear(id)
      },
      now: () => Date.now()
    })
    await bridge.handleInbound(
      h.botWid,
      {
        msgid: 'm-throw-delivery',
        aibotid: h.botWid,
        chattype: 'single',
        from: { userid: 'u-owner' },
        msgtype: 'text',
        text: { content: 'hello there' }
      },
      'req1'
    )
    await waitForCondition(() =>
      h.transports.some((t) => t.sent.some((s) => markdownContent(s.body).includes('未能确认')))
    )
  })

  it('only confirms promptShown after delivery succeeds, and retries an undelivered prompt', async () => {
    vi.useFakeTimers()
    try {
      const h = makeHarness()
      await h.service.attachBot({
        botWid: h.botWid,
        botId: h.botId,
        secret: 's',
        ownerUserId: 'u-owner'
      })
      const t = h.transports[0]!
      let failNext = true
      t.failSend = (body) => {
        if (failNext && markdownContent(body).includes('Choose')) {
          return new Error('offline')
        }
        return null
      }
      const prompt = {
        promptId: 'p-1',
        kind: 'question' as const,
        question: 'Choose?',
        options: [{ id: 'yes', label: 'Yes' }]
      }
      const ctx = {
        pendingPrompts: new Map(),
        retries: new Map(),
        timers: new Map(),
        inFlight: new Map(),
        getCredential: (id: string) => h.service.credentialsCache.get(id),
        getTransport: (id: string) => h.service.getTransport(id),
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: createFakeSeam supplies promptShown exercised by publishWeComPrompt
        seam: () => h.seam as never,
        now: () => Date.now()
      }
      const externalId = wecomConversationExternalId({
        botWid: h.botWid,
        chatId: 'u-owner',
        kind: 'dm'
      })
      await publishWeComPrompt(ctx, externalId, prompt)
      expect(h.seamCalls.promptShown).toEqual([])

      failNext = false
      await vi.advanceTimersByTimeAsync(3_100)
      expect(h.seamCalls.promptShown).toEqual(['p-1'])
      const sentCount = t.sent.length
      await publishWeComPrompt(ctx, externalId, prompt)
      expect(t.sent.length).toBe(sentCount)
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not resend delivered chunks when journal.sent fails on the first drain', async () => {
    const h = makeHarness()
    const ext = wecomConversationExternalId({ botWid: h.botWid, chatId: 'u-owner', kind: 'dm' })
    const text = `${'甲'.repeat(12_000)}\n\n${'乙'.repeat(12_000)}`
    h.journal.rows.push({
      account: `wecom:${h.botWid}`,
      deliveryId: 'd-retry-sent',
      conversation: { source: 'wecom', externalId: ext },
      sessionId: 's1',
      epoch: 'e1',
      messageId: 'm1',
      queued: false,
      fill: { outcome: 'answered', prose: text, answerDeliveryId: 'd-retry-sent', filledAt: 1 }
    })
    let failJournal = true
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow the fake journal handle's own `sent` method
    const j = h.journal.journal as {
      sent: (keys: { account: string; deliveryId: string }[]) => Promise<void>
    }
    const origSent = j.sent.bind(j)
    j.sent = async (keys) => {
      if (failJournal) {
        failJournal = false
        throw new Error('journal write failed')
      }
      return origSent(keys)
    }
    await h.service.attachBot({
      botWid: h.botWid,
      botId: h.botId,
      secret: 's',
      ownerUserId: 'u-owner'
    })
    const t = h.transports[0]!
    t.simulateReady()
    await h.service.drainer.drain(h.botWid)
    const firstBatch = t.sent.length
    expect(firstBatch).toBeGreaterThan(1)
    h.service.drainer.kick(h.botWid)
    await h.service.drainer.drain(h.botWid)
    await vi.waitFor(() =>
      expect(h.journal.sentKeys.some((k) => k.deliveryId === 'd-retry-sent')).toBe(true)
    )
    expect(t.sent.length).toBe(firstBatch)
  })

  it('classifies a transport drop after sendMsg starts as unknown_outcome, not unreachable', async () => {
    const dir = tempDir()
    const filePath = join(dir, 'f.txt')
    writeFileSync(filePath, 'payload')
    const transport = new HarnessTransport(
      { botId: 'b1', secret: 's', wsUrl: 'ws://127.0.0.1:1' },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: callbacks unused in sendWeComFiles
      {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial deps stub exercising only forgetDeletedBot's collaborator calls
      } as never,
      () => true
    )
    transport.failSend = () => new Error('WeCom socket closed before ack')
    const res = await sendWeComFiles(
      () => transport,
      wecomConversationExternalId({ botWid: 'b1', chatId: 'u1', kind: 'dm' }),
      [{ path: filePath, name: 'f.txt', isImage: false }]
    )
    expect(res.failed).toBe('unknown_outcome')
  })
})

describe('teammate admission for WeCom setup', () => {
  it('admits Admin first-time bots.wecom.connect while keeping botId scope, disconnect links and bots.update guards', async () => {
    const scope = { kind: 'bot-share' as const, botId: 'shared-bot', accountId: 'acct-mate' }
    const context = {
      runtime: {
        parts: {
          bots: {
            records: {
              list: () => [
                { id: 'shared-bot' },
                { id: 'other-bot', wecomBots: [{ wecomBotId: 'ww_taken' }] }
              ]
            }
          }
        }
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: context stub supplying fields read by teammateAgentRefusal
    const ctx = context as never
    const connect = (p: Record<string, unknown>) =>
      teammateAgentRefusal(ctx, scope, 'bots.wecom.connect', p)
    expect(connect({ botId: 'shared-bot', botWid: 'ww_brand_new', secret: 's' })).toBeNull()
    expect(connect({ botId: 'other-bot', botWid: 'ww_brand_new', secret: 's' })).not.toBeNull()
    // A botWid owned by another bot passes botId admission and is stopped by preflight BOT_WECOM_BOT_ID_IN_USE.
    expect(connect({ botId: 'shared-bot', botWid: 'ww_taken', secret: 's' })).toBeNull()
    expect(
      teammateAgentRefusal(ctx, scope, 'bots.wecom.disconnect', {
        botId: 'shared-bot',
        botWid: 'ww_taken'
      })
    ).not.toBeNull()

    // bots.update wecomBots guard lives in updateBot; invoke it with a teammate callerScope and a spy store.
    let persisted = false
    await expect(
      updateBotRpc(
        { botId: 'shared-bot', updates: { wecomBots: [{ wecomBotId: 'ww_1' }] } },
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: context stub reads callerScope and records.list/update only
        {
          callerScope: scope,
          runtime: {
            parts: {
              bots: {
                records: {
                  list: () => [],
                  update: async () => {
                    persisted = true
                    return { id: 'shared-bot' }
                  }
                }
              }
            }
          }
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial RpcContext stub
        } as never
      )
    ).rejects.toThrow(/Only the owner/)
    expect(persisted).toBe(false)
  })
})
