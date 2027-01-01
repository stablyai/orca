import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import { wecomConversationExternalId } from '#shared/connectors/wecom-addressing'
import { wecomPeopleFound } from '#shared/bots/access/bot-people-found'
import { applyBotUpdates } from '#shared/rpc-contract/bots-params'
import { BOT_WECOM_METHODS } from '../runtime/rpc/methods/bots/connectors/bots-wecom'
import { DECLARED_RPC_CALLERS } from '../runtime/rpc/callers/declared-rpc-callers.generated'
import { WeComStateStore } from './wecom-state-store'
import { sendWeComFiles } from './wecom-outbound-files'
import { WeComApiError, type WeComTransportFactory } from './wecom-transport'
import {
  HarnessTransport,
  createFakeJournal,
  owedRow,
  setupWeComTestLifecycle
} from './__tests__/wecom-test-harness'

const { tempDir, makeHarness } = setupWeComTestLifecycle()

afterEach(() => {
  vi.restoreAllMocks()
})

const sentMarkdown = (body: Record<string, unknown>): string => {
  const md = body.markdown
  return md && typeof md === 'object' && 'content' in md ? String(md.content) : ''
}

describe('WeCom round-5 review repairs', () => {
  it('catalog refuses phones for the five privileged WeCom methods and allows people', () => {
    for (const name of [
      'bots.wecom.connect',
      'bots.wecom.disconnect',
      'bots.wecom.retry',
      'bots.wecom.claimState',
      'bots.wecom.exportDiagnostics'
    ]) {
      expect(DECLARED_RPC_CALLERS[name]?.phone).toBe('refused')
    }
    expect(DECLARED_RPC_CALLERS['bots.wecom.state']?.phone).toBe('refused')
    expect(DECLARED_RPC_CALLERS['bots.wecom.people']?.phone).toBe('execution-host')
  })

  it('recovers a revoked teammate connect without leaving a saved credential or link', async () => {
    const h = makeHarness({ seedLinks: [] })
    const connect = BOT_WECOM_METHODS.find((m) => m.name === 'bots.wecom.connect')!
    const access: { current: 'full' | 'member' } = { current: 'full' }
    const ctx = {
      callerScope: { kind: 'bot-share', botId: h.botId, accountId: 'acct-mate' },
      runtime: {
        parts: {
          bots: {
            wecomHost: h.service,
            records: {
              list: () => h.bots,
              update: (id: string, updater: (b: unknown) => Record<string, unknown>) => {
                const target = h.bots.find((b) => b.id === id)!
                Object.assign(target, updater(target))
                return Promise.resolve(target)
              },
              shareRoles: {
                accessOf: () => access.current,
                endWithAccess: () => undefined
              }
            }
          }
        }
      }
    }

    // Revoke right after the credential save, before first connect completes.
    const origSave = h.store.saveBot.bind(h.store)
    vi.spyOn(h.store, 'saveBot').mockImplementation(async (input) => {
      const saved = await origSave(input)
      access.current = 'member'
      return saved
    })
    const revokedMidSave = await connect.handler(
      { botId: h.botId, botWid: 'ww_revoked_1', secret: 's' },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial RpcContext double exercising only WeCom connect fields
      ctx as never
    )
    expect(revokedMidSave).toMatchObject({
      ok: true,
      value: { status: 'auth_error', error: 'denied' }
    })
    expect(await h.store.getBot('ww_revoked_1')).toBeNull()
    expect(h.service.managed.has('ww_revoked_1')).toBe(false)
    expect(h.service.credentialsCache.has('ww_revoked_1')).toBe(false)
    expect(h.bot.wecomBots ?? []).toEqual([])
    expect(ctx.runtime.parts.bots.records.shareRoles).toBeDefined()

    // Owner calling path (no teammate scope) still succeeds normally.
    access.current = 'full'
    vi.restoreAllMocks()
    const ownerRes = await connect.handler(
      { botId: h.botId, botWid: 'ww_owner_ok', secret: 's2' },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial RpcContext double for owner caller
      {
        runtime: {
          parts: {
            bots: {
              wecomHost: h.service,
              records: ctx.runtime.parts.bots.records
            }
          }
        }
      } as never
    )
    expect(ownerRes).toMatchObject({ ok: true, value: { status: 'pending_claim' } })
  })

  it('cancels pending transport creation on detachBot during transport factory await and rolls back rejected link writes', async () => {
    const factoryGate = Promise.withResolvers<void>()
    const factoryEntered = Promise.withResolvers<void>()
    const createdTransports: HarnessTransport[] = []
    const h = makeHarness({ seedLinks: [] })
    h.service.deps.transportFactory = undefined
    const deferredFactory: () => Promise<WeComTransportFactory> = async () => {
      factoryEntered.resolve()
      await factoryGate.promise
      return (options, callbacks) => {
        const t = new HarnessTransport(options, callbacks, () => true)
        createdTransports.push(t)
        return t
      }
    }
    vi.spyOn(h.service, 'defaultTransportFactory').mockImplementation(deferredFactory)

    const pending = h.service.attachBot({
      botWid: 'ww_detach_race',
      botId: h.botId,
      secret: 's',
      ownerUserId: 'u-owner'
    })
    await factoryEntered.promise
    await h.service.detachBot('ww_detach_race')
    factoryGate.resolve()
    await expect(pending).rejects.toThrow()
    expect(h.service.managed.has('ww_detach_race')).toBe(false)
    expect(h.service.credentialsCache.has('ww_detach_race')).toBe(false)
    expect(await h.store.getBot('ww_detach_race')).toBeNull()
    expect(createdTransports.filter((t) => t.connectCalls > 0)).toHaveLength(0)

    // writePendingLink rejection must roll back the candidate credential and transport.
    const h2 = makeHarness({ seedLinks: [] })
    const prevUpdate = h2.service.deps.updateBot
    h2.service.deps.updateBot = async (id, updater) => {
      const next = updater(h2.bots.find((b) => b.id === id)!)
      if (next.wecomBots?.some((w) => w.wecomBotId === 'ww_link_reject')) {
        throw new Error('injected link write failure')
      }
      return prevUpdate(id, updater)
    }
    await expect(
      h2.service.connectWithCredentials({
        botId: h2.botId,
        botWid: 'ww_link_reject',
        secret: 's'
      })
    ).rejects.toThrow('injected link write failure')
    expect(await h2.store.getBot('ww_link_reject')).toBeNull()
    expect(h2.service.managed.has('ww_link_reject')).toBe(false)
    expect(h2.service.credentialsCache.has('ww_link_reject')).toBe(false)
  })

  it('keeps reply progress when listReplyProgress read fails, defers delivery, and retries with a timer cleared by stop()', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    try {
      const externalId = wecomConversationExternalId({
        botWid: 'ww_bot_001',
        chatId: 'u-owner',
        kind: 'dm'
      })
      const text = `${'甲'.repeat(12_000)}\n\n${'乙'.repeat(12_000)}`
      const h = makeHarness({ retryBaseMs: 100, journal: createFakeJournal() })
      h.journal.rows.push(owedRow(`wecom:${h.botWid}`, 'd-restore-fail', externalId, text))
      // Persist acknowledged chunk 1 on disk first.
      const seed = new WeComStateStore(join(h.dir, 'wecom', 'seed-state.json'))
      await seed.saveReplyProgress(h.botWid, `${externalId}\0d-restore-fail`, {
        chunksSent: 1,
        posted: false
      })
      writeFileSync(
        join(h.dir, 'wecom', 'state.json'),
        JSON.stringify({
          version: 1,
          bots: {},
          progress: (await seed.listReplyProgress(h.botWid)) && {
            [h.botWid]: {
              [`${externalId}\0d-restore-fail`]: {
                chunksSent: 1,
                posted: false,
                updatedAt: Date.now()
              }
            }
          }
        })
      )

      let readFails = true
      const listSpy = vi.spyOn(h.stateStore, 'listReplyProgress').mockImplementation(() =>
        readFails
          ? Promise.reject(new Error('EACCES'))
          : Promise.resolve({
              [`${externalId}\0d-restore-fail`]: {
                chunksSent: 1,
                posted: false,
                updatedAt: Date.now()
              }
            })
      )

      await h.service.attachBot({ botWid: h.botWid, botId: h.botId, secret: 's' })
      await h.service.drainer.drain(h.botWid)
      const t = h.transports[0]!
      expect(listSpy.mock.calls.length).toBeGreaterThan(0)
      const callsAfterFailure = listSpy.mock.calls.length
      expect(h.journal.sentKeys).toHaveLength(0)
      expect(t.sent).toHaveLength(0)

      // Retry fires from the backoff timer once reads succeed and resumes from chunk 1 only.
      readFails = false
      await vi.advanceTimersByTimeAsync(150)
      await vi.waitFor(() =>
        expect(h.journal.sentKeys.some((k) => k.deliveryId === 'd-restore-fail')).toBe(true)
      )
      expect(listSpy.mock.calls.length).toBeGreaterThan(callsAfterFailure)
      const { chunkWeComMarkdown } = await import('./wecom-text')
      const allChunks = chunkWeComMarkdown(text)
      expect(allChunks.length).toBeGreaterThan(2)
      const contents = t.sent.map((s) => sentMarkdown(s.body))
      expect(contents).toEqual(allChunks.slice(1))

      // After clearBot forgets restoredBots, a failing read schedules a retry timer that stop() clears.
      await h.service.drainer.clearBot(h.botWid)
      readFails = true
      await h.service.drainer.drain(h.botWid)
      expect(vi.getTimerCount()).toBeGreaterThan(0)
      h.service.drainer.stop()
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('surfaces listReplyProgress errors on corrupt state.json instead of returning empty progress', async () => {
    const path = join(tempDir(), 'state.json')
    writeFileSync(path, '{ not valid json')
    await expect(new WeComStateStore(path).listReplyProgress('w1')).rejects.toThrow()
  })

  it('keeps an answer progress across page 1 even before all its owed rows on page 2 are sent, then clears after page 2', async () => {
    const externalId = wecomConversationExternalId({
      botWid: 'ww_bot_001',
      chatId: 'u-owner',
      kind: 'dm'
    })
    const answerDeliveryId = 'ans-split'
    // 49 filler rows + 2 rows of one answer straddling positions 50 and 51.
    const filler = Array.from({ length: 49 }, (_, i) =>
      owedRow(`wecom:ww_bot_001`, `a-${String(i).padStart(3, '0')}`, externalId, `f-${i}`)
    )
    const r1 = owedRow('wecom:ww_bot_001', 'z-50', externalId, '跨页回复正文')
    const r2 = owedRow('wecom:ww_bot_001', 'z-51', externalId, '跨页回复正文')
    const rows = [
      ...filler,
      { ...r1, fill: { ...r1.fill!, answerDeliveryId } },
      { ...r2, fill: { ...r2.fill!, answerDeliveryId } }
    ]
    const baseJournal = createFakeJournal(rows)
    // Fail page 2 read the first time so drain stops after page 1, proving progress survives the gap.
    let failPage2 = true
    const h = makeHarness({ journal: baseJournal, retryBaseMs: 60_000 })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fake journal handle narrowed to override readOwed
    const j = h.journal.journal as {
      readOwed: (account: string, after: string | null, limit: number) => Promise<typeof rows>
    }
    const origReadOwed = j.readOwed.bind(j)
    j.readOwed = async (account, after, limit) => {
      if (after !== null && failPage2) {
        failPage2 = false
        throw new Error('page 2 read failed')
      }
      return origReadOwed(account, after, limit)
    }
    await h.service.attachBot({ botWid: h.botWid, botId: h.botId, secret: 's' })
    await h.service.drainer.drain(h.botWid)

    expect(
      h.transports[0]!.sent.filter((s) => s.body.msgtype === 'markdown').map((s) =>
        sentMarkdown(s.body)
      )
    ).toEqual(expect.arrayContaining(['跨页回复正文']))
    const countBefore = h.transports[0]!.sent.filter(
      (s) => sentMarkdown(s.body) === '跨页回复正文'
    ).length
    expect(countBefore).toBe(1)

    // Retry of page 2 must mark z-51 sent WITHOUT re-posting 跨页回复正文.
    await h.service.drainer.drain(h.botWid)
    expect(h.journal.sentKeys.some((k) => k.deliveryId === 'z-51')).toBe(true)
    expect(
      h.transports[0]!.sent.filter((s) => sentMarkdown(s.body) === '跨页回复正文')
    ).toHaveLength(1)
    const progressLeft = await h.stateStore.listReplyProgress(h.botWid)
    expect(Object.keys(progressLeft)).toEqual([])
  })

  it('returns textPosted: false when caption drain still owes rows and file upload is rejected', async () => {
    const dir = tempDir()
    const filePath = join(dir, 'f.txt')
    writeFileSync(filePath, 'hi')
    const externalId = wecomConversationExternalId({ botWid: 'w1', chatId: 'u1', kind: 'dm' })
    const transport = new HarnessTransport(
      { botId: 'w1', secret: 's', wsUrl: 'ws://127.0.0.1:1' },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: callbacks unused here
      {} as never,
      () => true
    )
    transport.failUpload = () => new WeComApiError('invalid media', 40007)
    const res = await sendWeComFiles(
      () => transport,
      externalId,
      [{ path: filePath, name: 'f.txt', isImage: false }],
      async () => false
    )
    expect(res).toMatchObject({ sent: 0, failed: 'rejected', textPosted: false })

    const resOk = await sendWeComFiles(
      () => transport,
      externalId,
      [{ path: filePath, name: 'f.txt', isImage: false }],
      async () => true
    )
    expect(resOk).toMatchObject({ sent: 0, failed: 'rejected', textPosted: true })
  })

  it('prunes stale WeCom members on an addMembers-only update against saved links', () => {
    const bot = makeTestBot({
      wecomBots: [{ wecomBotId: 'ww_kept' }],
      members: [
        { id: 'u1', name: 'U1', source: 'wecom', workspaceId: 'ww_removed' },
        { id: 'u2', name: 'U2', source: 'wecom', workspaceId: 'ww_kept' }
      ]
    })
    const next = applyBotUpdates(bot, {
      addMembers: [{ id: 'u3', name: 'U3', source: 'wecom', workspaceId: 'ww_removed' }]
    })
    expect(next.members.map((m) => m.id)).toEqual(['u2'])
  })

  it('wecomPeopleFound excludes groups when includeGroups is false and includes them when true', () => {
    const found = {
      people: [{ userId: 'u1', name: 'Sam' }],
      groups: [{ chatId: 'g1', name: 'Dev' }]
    }
    expect(wecomPeopleFound(found, false).members.map((m) => m.id)).toEqual(['u1'])
    expect(wecomPeopleFound(found, true).members.map((m) => m.id)).toEqual(['u1', 'g1'])
  })
})
