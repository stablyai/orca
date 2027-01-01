import { createCipheriv } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { WECOM_MAX_CONTENT_BYTES } from '#shared/connector-bot-wecom-contract'
import { enqueueLocalFilledReply } from '../local-connectors/disconnect-replies'
import { WeComCredentialStore } from './wecom-credential-store'
import { WeComHostService } from './wecom-host-service'
import { WeComStateStore } from './wecom-state-store'
import { sendWeComFiles } from './wecom-outbound-files'
import { prepareWeComInboundMedia } from './wecom-media'
import { wecomConversationExternalId } from '#shared/connectors/wecom-addressing'
import { chunkWeComMarkdown } from './wecom-text'
import {
  WeComApiError,
  type WeComTransportCallbacks,
  type WeComTransportOptions
} from './wecom-transport'
import { downloadWeComFile } from './wecom-transport-media'

const markdownContent = (body: Record<string, unknown>): string => {
  const markdown = body.markdown
  return markdown && typeof markdown === 'object' && 'content' in markdown
    ? String(markdown.content)
    : ''
}
import {
  credentialInput,
  HarnessTransport,
  owedRow,
  setupWeComTestLifecycle,
  waitForCondition
} from './__tests__/wecom-test-harness'

const { tempDir, makeHarness, trackCleanup } = setupWeComTestLifecycle()

describe('WeCom lifecycle & connect repairs (H1, H3, M2, M3, Low-1)', () => {
  it('H1: rolls back on connect timeout for existing botWid (restores prior secret and reconnects)', async () => {
    const h = makeHarness({ connectTimeoutMs: 80 })
    await h.service.attachBot({
      botWid: h.botWid,
      botId: h.botId,
      secret: 'good-secret',
      ownerUserId: 'u-owner'
    })
    expect((await h.store.getBot(h.botWid))?.secret).toBe('good-secret')

    // Next transport for the same botWid never emits ready or auth error (proxy blackhole).
    h.setAutoReady(() => false)
    const result = await h.service.connectWithCredentials({
      botId: h.botId,
      botWid: h.botWid,
      secret: 'blackhole-secret'
    })
    expect(result).toEqual({ status: 'auth_error', error: 'wecom_credentials_rejected' })
    const restored = await h.store.getBot(h.botWid)
    expect(restored?.secret).toBe('good-secret')
    expect(restored?.ownerUserId).toBe('u-owner')
    expect(h.service.credentialsCache.get(h.botWid)?.secret).toBe('good-secret')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: WeComHostService created with HarnessTransport factory in this harness, narrowing test handle back
    const currentTransport = h.service.getTransport(h.botWid) as HarnessTransport | null
    expect(currentTransport?.options.secret).toBe('good-secret')
    expect(
      h.transports.some((t) => t.options.secret === 'blackhole-secret' && t.disconnectCalls > 0)
    ).toBe(true)
  })

  it('H1: rolls back on connect timeout for a brand-new botWid leaving no credential or link residue', async () => {
    const h = makeHarness({ seedLinks: [], connectTimeoutMs: 80 })
    h.setAutoReady(() => false)
    const result = await h.service.connectWithCredentials({
      botId: h.botId,
      botWid: 'ww_new_blackhole',
      secret: 'bad-secret'
    })
    expect(result).toEqual({ status: 'auth_error', error: 'wecom_credentials_rejected' })
    expect(await h.store.getBot('ww_new_blackhole')).toBeNull()
    expect(h.service.credentialsCache.has('ww_new_blackhole')).toBe(false)
    expect(h.service.getTransport('ww_new_blackhole')).toBeNull()
    expect(h.bot.wecomBots ?? []).toEqual([])
  })

  it('H3: saveBot and commitWeComLink keep installationId stable across secret/owner updates', async () => {
    const store = new WeComCredentialStore(join(tempDir(), 'bots.enc'))
    const first = await store.saveBot(credentialInput({ botWid: 'w1', botId: 'b1', secret: 's1' }))
    const second = await store.saveBot(
      credentialInput({ botWid: 'w1', botId: 'b1', secret: 's2', ownerName: 'Alice' })
    )
    expect(second.installationId).toBe(first.installationId)
    expect(second.secret).toBe('s2')
    const explicit = await store.saveBot(
      credentialInput({
        botWid: 'w1',
        botId: 'b1',
        secret: 's3',
        installationId: 'explicit-install'
      })
    )
    expect(explicit.installationId).toBe('explicit-install')

    // connectWithCredentials -> attachBot path also keeps installationId after pairing.
    const h = makeHarness()
    const r1 = await h.service.connectWithCredentials({
      botId: h.botId,
      botWid: h.botWid,
      secret: 'initial-secret'
    })
    expect(r1.status).toBe('pending_claim')
    if (r1.status !== 'pending_claim') {
      return
    }
    const beforeClaim = await h.store.getBot(h.botWid)
    h.transports[0]!.simulateInbound({
      msgid: 'm-claim-install',
      aibotid: h.botWid,
      chattype: 'single',
      from: { userid: 'u-owner' },
      msgtype: 'text',
      text: { content: r1.code }
    })
    await waitForCondition(() => h.pairedEvents.length === 1)
    const r2 = await h.service.connectWithCredentials({
      botId: h.botId,
      botWid: h.botWid,
      secret: 'rotated-secret'
    })
    expect(r2.status).toBe('connected')
    expect((await h.store.getBot(h.botWid))?.installationId).toBe(beforeClaim?.installationId)
  })

  it('H3: replaceBotWid keeps old link/connection alive during pending_claim and swaps atomically on owner claim', async () => {
    const oldWid = 'ww_old_wid'
    const newWid = 'ww_new_wid'
    const h = makeHarness({
      botWid: oldWid,
      seedLinks: [{ wecomBotId: oldWid, botName: 'OldBot', ownerWeComUserId: 'u-old' }],
      members: [
        { id: 'm1', name: 'Member 1', source: 'wecom', workspaceId: oldWid },
        { id: 'm2', name: 'Member 2', source: 'wecom', workspaceId: oldWid }
      ]
    })
    await h.service.attachBot({
      botWid: oldWid,
      botId: h.botId,
      secret: 'old-secret',
      ownerUserId: 'u-old'
    })
    expect(h.service.getTransport(oldWid)).not.toBeNull()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: WeComHostService created with HarnessTransport factory in this harness, narrowing test handle back
    const oldTransport = h.service.getTransport(oldWid) as HarnessTransport

    const res = await h.service.connectWithCredentials({
      botId: h.botId,
      botWid: newWid,
      secret: 'new-secret',
      replaceBotWid: oldWid
    })
    expect(res.status).toBe('pending_claim')
    if (res.status !== 'pending_claim') {
      return
    }

    // Old link, old credential and old transport are untouched; new link added without owner.
    expect((h.bot.wecomBots ?? []).map((w) => w.wecomBotId).sort()).toEqual([oldWid, newWid].sort())
    expect((h.bot.wecomBots ?? []).find((w) => w.wecomBotId === oldWid)?.ownerWeComUserId).toBe(
      'u-old'
    )
    expect(
      (h.bot.wecomBots ?? []).find((w) => w.wecomBotId === newWid)?.ownerWeComUserId
    ).toBeUndefined()
    expect(await h.service.getCredential(oldWid)).not.toBeNull()
    expect(h.service.getTransport(oldWid)).toBe(oldTransport)
    expect(oldTransport.disconnectCalls).toBe(0)

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: WeComHostService created with HarnessTransport factory in this harness, narrowing test handle back
    const newTransport = h.service.getTransport(newWid) as HarnessTransport
    expect(newTransport).toBeTruthy()
    newTransport.simulateInbound({
      msgid: 'm-replace-claim',
      aibotid: newWid,
      chattype: 'single',
      from: { userid: 'u-new' },
      msgtype: 'text',
      text: { content: res.code }
    })
    await waitForCondition(() => !(h.bot.wecomBots ?? []).some((w) => w.wecomBotId === oldWid))
    await waitForCondition(() => !h.service.credentialsCache.has(oldWid))
    expect(await h.service.getCredential(oldWid)).toBeNull()
    expect(h.service.getTransport(oldWid)).toBeNull()
    expect(oldTransport.disconnectCalls).toBeGreaterThan(0)
    expect((h.bot.wecomBots ?? []).map((w) => w.wecomBotId)).toEqual([newWid])
    expect(h.bot.wecomBots?.[0]?.ownerWeComUserId).toBe('u-new')
    const memberWorkspaceIds = h.bot.members
      .filter((m) => m.source === 'wecom')
      .map((m) => m.workspaceId)
    expect(memberWorkspaceIds).toEqual([newWid, newWid])
  })

  it('M2: persists outbox chunk progress to state.json and resumes without re-sending chunk 1 after restart', async () => {
    const externalId = wecomConversationExternalId({
      botWid: 'ww_bot_001',
      chatId: 'u-owner',
      kind: 'dm'
    })
    const text = `${'甲'.repeat(12_000)}\n\n${'乙'.repeat(12_000)}\n\n${'丙'.repeat(12_000)}`
    const chunks = chunkWeComMarkdown(text, WECOM_MAX_CONTENT_BYTES)
    expect(chunks.length).toBeGreaterThanOrEqual(3)

    const h = makeHarness()
    const sharedJournal = h.journal
    sharedJournal.rows.push(owedRow(`wecom:${h.botWid}`, 'd-persist', externalId, text))
    let chunkCalls = 0
    let failChunkIndex = 2
    h.service.drainer.stop()
    // Re-create a fresh service sharing the same store paths and journal with controlled failure.
    await h.service.stop()
    const dir = h.dir
    const store = new WeComCredentialStore(join(dir, 'wecom', 'bots.enc'))
    const stateStore = new WeComStateStore(join(dir, 'wecom', 'state.json'))
    const transports: HarnessTransport[] = []
    const factory = (o: WeComTransportOptions, cb: WeComTransportCallbacks) => {
      const t = new HarnessTransport(o, cb, () => true)
      const orig = t.sendMsg.bind(t)
      t.sendMsg = async (chatid, chatType, body) => {
        if (chunkCalls === failChunkIndex) {
          chunkCalls += 1
          throw new WeComApiError('socket closed', undefined)
        }
        chunkCalls += 1
        return orig(chatid, chatType, body)
      }
      transports.push(t)
      return t
    }
    const service = new WeComHostService(
      {
        userDataPath: dir,
        credentialStore: store,
        getBots: () => h.bots,
        updateBot: async () => undefined,
        seam: () => null,
        host: () => ({}),
        replyJournal: () => sharedJournal.journal,
        transportFactory: factory,
        isEnabled: () => true
      },
      { stateStore, connectTimeoutMs: 200, sleep: async () => undefined, retryBaseMs: 60_000 }
    )
    trackCleanup(() => service.stop())
    await service.attachBot({
      botWid: h.botWid,
      botId: h.botId,
      secret: 's',
      ownerUserId: 'u-owner'
    })
    await waitForCondition(() => chunkCalls === failChunkIndex + 1)
    await service.stop()

    // Persisted progress survives stop() and is written to state.json.
    const persisted = await new WeComStateStore(join(dir, 'wecom', 'state.json')).listReplyProgress(
      h.botWid
    )
    const entry = Object.values(persisted).find((p) => p.chunksSent === 2)
    expect(entry).toBeTruthy()

    // Restart with a brand-new drainer instance; resume from chunk 2 only.
    failChunkIndex = -1
    const transportsBefore = transports.length
    const stateStore2 = new WeComStateStore(join(dir, 'wecom', 'state.json'))
    const service2 = new WeComHostService(
      {
        userDataPath: dir,
        credentialStore: store,
        getBots: () => h.bots,
        updateBot: async () => undefined,
        seam: () => null,
        host: () => ({}),
        replyJournal: () => sharedJournal.journal,
        transportFactory: factory,
        isEnabled: () => true
      },
      { stateStore: stateStore2, connectTimeoutMs: 200, sleep: async () => undefined }
    )
    trackCleanup(() => service2.stop())
    await service2.attachBot({
      botWid: h.botWid,
      botId: h.botId,
      secret: 's',
      ownerUserId: 'u-owner'
    })
    await waitForCondition(() => sharedJournal.sentKeys.some((k) => k.deliveryId === 'd-persist'))
    const sentAfterRestart = transports
      .slice(transportsBefore)
      .flatMap((t) => t.sent.map((s) => markdownContent(s.body)))
    expect(sentAfterRestart[0]).toBe(chunks[2])
    expect(sentAfterRestart).not.toContain(chunks[0])
    expect(sentAfterRestart).not.toContain(chunks[1])
  })

  it('M2: non-retryable send errors send a degraded fallback (marking sent on success, settling when fallback is also permanently refused)', async () => {
    const externalId = wecomConversationExternalId({
      botWid: 'ww_bot_001',
      chatId: 'u-owner',
      kind: 'dm'
    })
    const fallbackText = '抱歉，这条回复未能成功发送，请重试或在 Orca 中查看。'

    // Case A: fallback succeeds -> marked sent, not retried.
    const h = makeHarness({ retryBaseMs: 40 })
    h.journal.rows.push(owedRow(`wecom:${h.botWid}`, 'd-bad', externalId, 'bad content'))
    let fallbackAllowed = false
    await h.service.attachBot({
      botWid: h.botWid,
      botId: h.botId,
      secret: 's',
      ownerUserId: 'u-owner'
    })
    const t = h.transports[0]!
    let fallbackAttempts = 0
    t.failSend = (body) => {
      if (markdownContent(body) === fallbackText) {
        fallbackAttempts += 1
        return fallbackAllowed ? null : new WeComApiError('network down', undefined)
      }
      return new WeComApiError('invalid markdown', 40007)
    }
    // Fallback also failing: retries on backoff, nothing marked sent.
    h.service.repliesFilled()
    await waitForCondition(() => fallbackAttempts >= 2)
    expect(h.journal.sentKeys).toHaveLength(0)
    expect(t.sent).toHaveLength(0)

    // Fallback now succeeds -> row marked sent and never re-sent by a later drain.
    fallbackAllowed = true
    h.service.drainer.kick(h.botWid)
    await waitForCondition(() => h.journal.sentKeys.some((k) => k.deliveryId === 'd-bad'))
    await h.service.stop()
    const fallbackCountAtStop = fallbackAttempts
    h.service.drainer.start()
    await h.service.drainer.drain(h.botWid)
    expect(t.sent.map((s) => markdownContent(s.body))).toEqual([fallbackText])
    expect(fallbackAttempts).toBe(fallbackCountAtStop)

    // Case B: both answer and fallback permanently refused -> row settles, no 15s re-send loop.
    const caseB = makeHarness({ retryBaseMs: 40 })
    caseB.journal.rows.push(owedRow(`wecom:${caseB.botWid}`, 'd-both-bad', externalId, 'bad'))
    await caseB.service.attachBot({
      botWid: caseB.botWid,
      botId: caseB.botId,
      secret: 's',
      ownerUserId: 'u-owner'
    })
    const tB = caseB.transports[0]!
    let attemptsB = 0
    tB.failSend = () => {
      attemptsB += 1
      return new WeComApiError('forbidden content', 40007)
    }
    caseB.service.repliesFilled()
    await waitForCondition(() => attemptsB >= 2)
    await caseB.service.drainer.drain(caseB.botWid)
    expect(caseB.journal.sentKeys.some((k) => k.deliveryId === 'd-both-bad')).toBe(true)
    const settledAttempts = attemptsB
    // The row is settled (posted=true persisted): further drains never touch sendMsg again.
    caseB.service.repliesFilled()
    await caseB.service.drainer.drain(caseB.botWid)
    expect(attemptsB).toBe(settledAttempts)
    const persisted = await caseB.stateStore.listReplyProgress(caseB.botWid)
    expect(persisted).toEqual({})
  })

  it('M3: drainer restarts cleanly after service.stop() -> service.start(), and clearBot releases activeBindings', async () => {
    const externalId = wecomConversationExternalId({
      botWid: 'ww_bot_001',
      chatId: 'u-owner',
      kind: 'dm'
    })
    const h = makeHarness()
    await h.service.attachBot({
      botWid: h.botWid,
      botId: h.botId,
      secret: 's',
      ownerUserId: 'u-owner'
    })
    await h.service.stop()
    const row = owedRow(`wecom:${h.botWid}`, 'd-after-restart', externalId, 'after restart')
    h.journal.rows.push(row)
    await h.service.start()
    await waitForCondition(() => h.journal.sentKeys.some((k) => k.deliveryId === 'd-after-restart'))

    // activeBindings check via enqueueLocalFilledReply stamping.
    const cred = await h.service.getCredential(h.botWid)
    const stampedRows: { bindingId?: string }[] = []
    const captureJournal = {
      enqueueFilled: async (r: { bindingId?: string }) => {
        stampedRows.push(r)
        return true
      }
    }
    expect(cred?.installationId).toBeTruthy()
    // enqueueLocalFilledReply stamps from activeBindings for the bound installationId.
    await enqueueLocalFilledReply(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test mock/stub implementing only the interface members exercised by this test
      captureJournal as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test mock/stub implementing only the interface members exercised by this test
      {
        account: `wecom:${h.botWid}`,
        deliveryId: 'x2'
      } as never
    )
    expect(stampedRows[0]?.bindingId).toBe(cred!.installationId)

    // Re-bind so bindings map exists again, then clearBot must clear global activeBindings.
    h.service.drainer.bind(h.botWid, cred!.installationId)
    await h.service.drainer.clearBot(h.botWid)
    stampedRows.length = 0
    await enqueueLocalFilledReply(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test mock/stub implementing only the interface members exercised by this test
      captureJournal as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test mock/stub implementing only the interface members exercised by this test
      {
        account: `wecom:${h.botWid}`,
        deliveryId: 'x3'
      } as never
    )
    expect(stampedRows[0]?.bindingId).toBeUndefined()
  })

  it('M2: state store prunes progress older than 24h and caps per-bot entries at 100', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(1_770_000_000_000))
    try {
      const stateStore = new WeComStateStore(join(tempDir(), 'state.json'))
      const now = 1_770_000_000_000
      await stateStore.saveReplyProgress(
        'w1',
        'old',
        { chunksSent: 1, posted: false },
        now - 25 * 3600_000
      )
      for (let i = 0; i < 105; i += 1) {
        await stateStore.saveReplyProgress('w1', `k${i}`, { chunksSent: 0, posted: false }, now + i)
      }
      const list = await stateStore.listReplyProgress('w1')
      expect(Object.keys(list)).toHaveLength(100)
      expect(list.old).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })

  it('M6: sendWeComFiles classifies local parameter errors as rejected and network errors by reachability', async () => {
    const dir = tempDir()
    const f1 = join(dir, 'a.txt')
    writeFileSync(f1, 'hello')
    const items = [{ path: f1, name: 'a.txt', isImage: false }]
    const ext = wecomConversationExternalId({ botWid: 'w1', chatId: 'u1', kind: 'dm' })

    const makeTransport = (uploadErr: unknown, opts?: { failSend?: boolean }) => {
      const t = new HarnessTransport(
        { botId: 'w1', secret: 's', wsUrl: 'ws://x' },
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test mock/stub implementing only the interface members exercised by this test
        {} as never,
        () => true
      )
      t.failUpload = () => uploadErr
      if (opts?.failSend) {
        t.failSend = () => new Error('upload ok but send invalid')
      }
      return t
    }

    expect(
      await sendWeComFiles(
        () => makeTransport(new Error('WeCom media too large: 101 chunks')),
        ext,
        items
      )
    ).toMatchObject({ sent: 0, failed: 'rejected' })
    expect(
      await sendWeComFiles(() => makeTransport(new Error('Invalid filename parameter')), ext, items)
    ).toMatchObject({ sent: 0, failed: 'rejected' })
    expect(
      await sendWeComFiles(
        () => makeTransport(new WeComApiError('WeCom upload init returned no upload_id')),
        ext,
        items
      )
    ).toMatchObject({ sent: 0, failed: 'unknown_outcome' })
    expect(
      await sendWeComFiles(() => makeTransport(new Error('socket closed ECONNRESET')), ext, items)
    ).toMatchObject({ sent: 0, failed: 'unreachable' })
  })

  it('Low-1: downloadFile forwards AbortSignal to fetch and enforces the 20MB limit early and after download', async () => {
    const controller = new AbortController()
    const originalFetch = globalThis.fetch
    let seenSignal: AbortSignal | undefined
    let bodyBytes = Buffer.from('small')
    try {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test global fetch stub matching the Response-returning fetch signature used by transport media code
      globalThis.fetch = (async (_url: string | URL, init?: RequestInit) => {
        seenSignal = init?.signal ?? undefined
        return new Response(bodyBytes, {
          status: 200,
          headers: { 'content-length': String(bodyBytes.length) }
        })
      }) as typeof fetch
      const key = Buffer.alloc(32, 7)
      const encrypt = (plain: Buffer) => {
        const padLen = 32 - (plain.length % 32)
        const padded = Buffer.concat([plain, Buffer.alloc(padLen, padLen)])
        const cipher = createCipheriv('aes-256-cbc', key, key.subarray(0, 16))
        cipher.setAutoPadding(false)
        return Buffer.concat([cipher.update(padded), cipher.final()])
      }
      bodyBytes = encrypt(Buffer.from('wecom secret text'))
      const out = await downloadWeComFile('https://example.com/a.bin', key.toString('base64'), {
        signal: controller.signal
      })
      expect(seenSignal).toBe(controller.signal)
      expect(out.toString('utf8')).toBe('wecom secret text')

      bodyBytes = Buffer.alloc(21 * 1024 * 1024, 1)
      await expect(
        downloadWeComFile('https://example.com/big.bin', key.toString('base64'), {
          signal: controller.signal
        })
      ).rejects.toThrow(/too large/i)

      // Abort signal aborts fetch when fetch rejects with AbortError.
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test global fetch stub matching the Response-returning fetch signature used by transport media code
      globalThis.fetch = (async (_url: string | URL, init?: RequestInit) => {
        if (init?.signal?.aborted) {
          throw new DOMException('aborted', 'AbortError')
        }
        return new Response(bodyBytes)
      }) as typeof fetch
      const aborted = new AbortController()
      aborted.abort()
      await expect(
        downloadWeComFile('https://example.com/abort.bin', key.toString('base64'), {
          signal: aborted.signal
        })
      ).rejects.toThrow()
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('Low-1: inbound media passes signal to transport.downloadFile and flags oversized buffers as too_large', async () => {
    const h = makeHarness()
    await h.service.attachBot({
      botWid: h.botWid,
      botId: h.botId,
      secret: 's',
      ownerUserId: 'u-owner'
    })
    const t = h.transports[0]!
    const controller = new AbortController()
    t.downloadData = Buffer.from('tiny file')
    await prepareWeComInboundMedia(
      t,
      {
        msgid: 'm-media-sig',
        aibotid: h.botWid,
        chattype: 'single',
        from: { userid: 'u-owner' },
        msgtype: 'file',
        file: { url: 'https://wecom.example/f1', aeskey: 'a'.repeat(32) }
      },
      ['hi'],
      { signal: controller.signal }
    )
    expect(t.downloads[0]?.opts?.signal).toBeDefined()
    controller.abort()
    expect(t.downloads[0]?.opts?.signal?.aborted).toBe(true)
    expect(t.downloads[0]?.opts?.maxBytes).toBe(20 * 1024 * 1024)

    // Oversized returned buffer produces the 'over the 20 MB limit' notice and no saved attachment.
    t.downloadData = Buffer.alloc(20 * 1024 * 1024 + 16, 1)
    const oversized = await prepareWeComInboundMedia(
      t,
      {
        msgid: 'm-media-big',
        aibotid: h.botWid,
        chattype: 'single',
        from: { userid: 'u-owner' },
        msgtype: 'file',
        file: { url: 'https://wecom.example/f2', aeskey: 'a'.repeat(32) }
      },
      []
    )
    expect(oversized.images).toHaveLength(0)
    expect(oversized.notice).toContain('20 MB')
  })
})
