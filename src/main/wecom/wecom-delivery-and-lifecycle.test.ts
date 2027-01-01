import { writeFileSync } from 'node:fs'
import type * as fsPromises from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import { wecomConversationExternalId, wecomPlaceRef } from '#shared/connectors/wecom-addressing'
import type { JournalConnectorReplyRow } from '#shared/agent-session/journal/journal-connector-reply'
import type { OutboundFileItem } from '../local-connectors/outbound-files'
import { scheduleWeComReplacementRetry } from './wecom-replacement'
import { wecomChatActions } from './wecom-actions'
import { WeComStateStore } from './wecom-state-store'
import {
  HarnessTransport,
  credentialInput,
  createFakeJournal,
  owedRow,
  setupWeComTestLifecycle
} from './__tests__/wecom-test-harness'

const writeControl = vi.hoisted(() => ({ fail: false }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof fsPromises>()
  return {
    ...actual,
    writeFile: (...args: Parameters<typeof actual.writeFile>) => {
      if (writeControl.fail) {
        return Promise.reject(Object.assign(new Error('read-only file system'), { code: 'EROFS' }))
      }
      return actual.writeFile(...args)
    }
  }
})

const { tempDir, makeHarness } = setupWeComTestLifecycle()

afterEach(() => {
  writeControl.fail = false
  vi.restoreAllMocks()
})

const pngBytes = () => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const fileItem = (path: string): OutboundFileItem => ({
  path,
  name: 'pic.png',
  isImage: true,
  imageMimeType: 'image/png'
})

describe('WeCom delivery ordering and host lifecycle repairs', () => {
  it('drains queued words once (including a drain already in flight) before sending files', async () => {
    const externalId = wecomConversationExternalId({
      botWid: 'ww_bot_001',
      chatId: 'u-owner',
      kind: 'dm'
    })
    // A: the file bridge waits for one drain of that bot before uploading/sending files.
    const h = makeHarness()
    await h.service.attachBot(
      credentialInput({ botWid: h.botWid, botId: h.botId, ownerUserId: 'u-owner' })
    )
    const t = h.transports[0]!
    t.simulateReady()
    await h.service.drainer.drain(h.botWid)

    const filePath = join(h.dir, 'pic.png')
    writeFileSync(filePath, pngBytes())

    const drainGate = Promise.withResolvers<void>()
    const order: string[] = []
    const drainSpy = vi.spyOn(h.service.drainer, 'drain').mockImplementation(() => {
      order.push('drain-start')
      return drainGate.promise.then(() => {
        order.push('drain-done')
      })
    })
    const origUpload = t.uploadMedia.bind(t)
    t.uploadMedia = async (data, type, filename) => {
      order.push('file')
      return origUpload(data, type, filename)
    }
    const bridgeSend = h.service.bridge.sendFiles(externalId, 'reply-1', [fileItem(filePath)])
    expect(drainSpy).toHaveBeenCalledWith(h.botWid)
    expect(order).toEqual(['drain-start'])
    drainGate.resolve()
    const res = await bridgeSend
    expect(res).toEqual({ sent: 1 })
    expect(order).toEqual(['drain-start', 'drain-done', 'file'])
    drainSpy.mockRestore()

    // B: an awaited drain() on a bot whose drain is already running waits for the re-woken pass
    // that reads rows queued after the first pass's snapshot (Lark/Telegram single-flight loop).
    const journal = createFakeJournal()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow the fake journal handle's own readOwed method
    const j = journal.journal as {
      readOwed: (
        account: string,
        after: string | null,
        limit: number
      ) => Promise<JournalConnectorReplyRow[]>
    }
    const origReadOwed = j.readOwed.bind(j)
    let holdNextRead = false
    const firstRead = Promise.withResolvers<void>()
    const readStarted = Promise.withResolvers<void>()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test journal double implementing only drainer-used methods
    const gatedJournal = {
      read: async () => journal.rows,
      readOwed: async (account: string, after: string | null, limit: number) => {
        if (holdNextRead) {
          holdNextRead = false
          const snapshot = await origReadOwed(account, after, limit)
          readStarted.resolve()
          await firstRead.promise
          return snapshot
        }
        return origReadOwed(account, after, limit)
      },
      fillOutcomes: async () => true,
      sent: async (keys: { account: string; deliveryId: string }[]) => {
        journal.sentKeys.push(...keys)
      },
      discardAccount: async () => true
    } as never
    const h2 = makeHarness({ journal: { ...journal, journal: gatedJournal } })
    await h2.service.attachBot(
      credentialInput({ botWid: h2.botWid, botId: h2.botId, ownerUserId: 'u-owner' })
    )
    const t2 = h2.transports[0]!
    t2.simulateReady()
    await h2.service.drainer.drain(h2.botWid)
    holdNextRead = true

    const inFlight = h2.service.drainer.drain(h2.botWid)
    await readStarted.promise
    journal.rows.push(owedRow('wecom:ww_bot_001', 'd-order-1', externalId, '说明文字'))
    h2.service.repliesFilled()
    const awaitedDrain = h2.service.drainer.drain(h2.botWid)
    firstRead.resolve()
    await Promise.all([inFlight, awaitedDrain])

    expect(t2.sent.some((frame) => frame.body.msgtype === 'markdown')).toBe(true)
  })

  it('rechecks cancellation after posting the caption and does not start file delivery', async () => {
    const controller = new AbortController()
    const captionGate = Promise.withResolvers<void>()
    const captionStarted = Promise.withResolvers<void>()
    const sendFiles = vi.fn(async () => ({ sent: 1 }))
    const host = {
      getCredential: async (id: string) => ({
        botWid: id,
        botId: 'orca-b',
        secret: 's',
        ownerUserId: 'owner-u',
        installationId: 'inst-1',
        updatedAt: ''
      }),
      postMarkdownResult: async () => {
        captionStarted.resolve()
        await captionGate.promise
        return 'sent' as const
      },
      bridge: { sendFiles }
    }
    const bot = makeTestBot({
      id: 'orca-b',
      wecomBots: [{ wecomBotId: 'ww_action_1', ownerWeComUserId: 'owner-u' }]
    })
    const dir = tempDir()
    const filePath = join(dir, 'pic.png')
    writeFileSync(filePath, pngBytes())
    const ref = wecomPlaceRef({ botWid: 'ww_action_1', chatId: 'owner-u', kind: 'dm' })

    const actPromise = wecomChatActions.act(
      { verb: 'attach', ref, args: { filePath, text: '说明' } },
      {
        bot,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial runtime double for chat actions
        runtime: {
          parts: { bots: { wecomHost: host, getExternalConversationSeam: () => null } }
        } as never,
        wakingTarget: null,
        readIsFor: async () => ({ kind: 'owner' }),
        signal: controller.signal
      }
    )
    await captionStarted.promise
    controller.abort()
    captionGate.resolve()
    const res = await actPromise

    expect(sendFiles).not.toHaveBeenCalled()
    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(res.refusal).toBe('request_aborted')
      expect(res.message).toContain('Request cancelled')
      expect(res.message).not.toContain('Nothing sent')
    }
  })

  it('does not let a callback pending across stop() rearm replacement retry timers, while restart retries still work', async () => {
    const timers = vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    try {
      const h = makeHarness({ seedLinks: [{ wecomBotId: 'ww_old_3' }] })
      await h.service.attachBot(
        credentialInput({ botWid: 'ww_old_3', botId: h.botId, ownerUserId: 'u-old' })
      )
      const newWid = 'ww_new_3'
      await h.service.connectWithCredentials({
        botId: h.botId,
        botWid: newWid,
        secret: 'new-s',
        replaceBotWid: 'ww_old_3'
      })
      await h.store.updateBot(newWid, { ownerUserId: 'u-new' })
      h.service.credentialsCache.set(newWid, (await h.store.getBot(newWid))!)

      const origUpdateBot = h.store.updateBot.bind(h.store)
      const markerClearStarted = Promise.withResolvers<void>()
      const releaseMarkerClear = Promise.withResolvers<void>()
      let holdMarkerClear = false
      vi.spyOn(h.store, 'updateBot').mockImplementation(async (wid, patch, expected) => {
        if (wid === newWid && patch.replaceBotWid === undefined) {
          markerClearStarted.resolve()
          if (holdMarkerClear) {
            await releaseMarkerClear.promise
          }
          return null
        }
        return origUpdateBot(wid, patch, expected)
      })

      holdMarkerClear = true
      const pendingRun = h.service.runReplacement(h.botId, newWid)
      await markerClearStarted.promise
      const stopping = h.service.stop()
      releaseMarkerClear.resolve()
      await pendingRun
      await stopping

      expect(h.service.replacementTimers.size).toBe(0)
      expect(vi.getTimerCount()).toBe(0)

      // Restart must still allow a normal retry timer to be scheduled and fire.
      await h.service.start()
      const origGetBot = h.store.getBot.bind(h.store)
      vi.spyOn(h.store, 'getBot').mockImplementation(async (wid) => {
        if (wid === 'ww_old_3') {
          throw new Error('injected read failure')
        }
        return origGetBot(wid)
      })
      await h.service.runReplacement(h.botId, newWid)
      expect(h.service.replacementTimers.has(newWid)).toBe(true)
      const retrySpy = vi.spyOn(h.service, 'runReplacement')
      await vi.advanceTimersByTimeAsync(5_000)
      expect(retrySpy.mock.calls.length).toBeGreaterThan(0)
      await h.service.stop()
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      timers.useRealTimers()
    }
  })

  it('continues cleaning remaining links in forgetBot when one cleanup fails, then rejects', async () => {
    const h = makeHarness()
    const botWids = ['ww_link_a', 'ww_link_b', 'ww_link_c']
    for (const wid of botWids) {
      await h.service.attachBot(credentialInput({ botWid: wid, botId: h.botId, ownerUserId: 'u1' }))
    }
    const origDelete = h.store.deleteBot.bind(h.store)
    const attempted: string[] = []
    vi.spyOn(h.store, 'deleteBot').mockImplementation(async (wid) => {
      attempted.push(wid)
      if (wid === botWids[0]) {
        throw new Error('injected delete failure')
      }
      return origDelete(wid)
    })

    let error: unknown
    await h.service.forgetBot(h.botId).catch((e: unknown) => {
      error = e
    })

    expect(attempted.toSorted()).toEqual([...botWids].toSorted())
    expect(error).toBeInstanceOf(Error)
    for (const wid of botWids.slice(1)) {
      expect(await h.store.getBot(wid)).toBeNull()
    }
    expect(h.service.managed.size).toBe(0)
  })

  it('restores loaded and pruned reply progress in listReplyProgress even when persisting fails', async () => {
    const now = Date.now()
    const dir = tempDir()
    const statePath = join(dir, 'state.json')
    writeFileSync(
      statePath,
      JSON.stringify({
        version: 1,
        bots: {},
        progress: {
          ww_progress: {
            fresh: { chunksSent: 2, posted: false, updatedAt: now },
            stale: { chunksSent: 1, posted: false, updatedAt: now - 25 * 60 * 60_000 }
          }
        }
      })
    )

    const store = new WeComStateStore(statePath)
    writeControl.fail = true
    const progress = await store.listReplyProgress('ww_progress')
    expect(Object.keys(progress)).toEqual(['fresh'])
    expect(progress.fresh?.chunksSent).toBe(2)
  })

  it('does not drop a wake queued on a newer run while an old run from before clearBot finishes', async () => {
    const externalId = wecomConversationExternalId({
      botWid: 'ww_bot_001',
      chatId: 'u-owner',
      kind: 'dm'
    })
    const journal = createFakeJournal()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow the fake journal handle's own methods
    const j = journal.journal as {
      readOwed: (
        account: string,
        after: string | null,
        limit: number
      ) => Promise<JournalConnectorReplyRow[]>
    }
    const origReadOwed = j.readOwed.bind(j)

    // Gate A (old token) on its sendMsg after it already read its snapshot.
    const sendStarted = Promise.withResolvers<void>()
    const releaseSend = Promise.withResolvers<void>()
    let holdSend = false
    const h = makeHarness({ journal })
    await h.service.attachBot(
      credentialInput({ botWid: h.botWid, botId: h.botId, ownerUserId: 'u-owner' })
    )
    const t = h.transports[0]!
    t.simulateReady()
    await h.service.drainer.drain(h.botWid)

    const origSendMsg = t.sendMsg.bind(t)
    t.sendMsg = async (chatid, chatType, body) => {
      if (holdSend) {
        sendStarted.resolve()
        await releaseSend.promise
      }
      return origSendMsg(chatid, chatType, body)
    }

    holdSend = true
    journal.rows.push(owedRow('wecom:ww_bot_001', 'd-old', externalId, '第一轮'))
    const runA = h.service.drainer.drain(h.botWid)
    await sendStarted.promise
    holdSend = false

    // clearBot clears tokens and running while A is mid-send; noteBot starts B with a new token.
    // Prevent discardAccount from discarding our test rows (or push B's row after B's read).
    const discardAccount = async () => true
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial journal override on fake handle
    ;(journal.journal as { discardAccount: unknown }).discardAccount = discardAccount
    await h.service.drainer.clearBot(h.botWid)

    const bReadStarted = Promise.withResolvers<void>()
    const releaseBRead = Promise.withResolvers<void>()
    let holdB = true
    j.readOwed = async (account: string, after: string | null, limit: number) => {
      if (holdB) {
        holdB = false
        const snap = await origReadOwed(account, after, limit)
        bReadStarted.resolve()
        await releaseBRead.promise
        return snap
      }
      return origReadOwed(account, after, limit)
    }

    const drainSpy = vi.spyOn(h.service.drainer, 'drain')
    h.service.drainer.noteBot(h.botWid)
    const runB = drainSpy.mock.results.at(-1)!.value
    await bReadStarted.promise

    // Queue a new row and wake B while B is still inside its gated readOwed -> B's again becomes true.
    journal.rows.push(owedRow('wecom:ww_bot_001', 'd-new', externalId, '新行'))
    h.service.repliesFilled()

    // A finishes while B is paused: A's finally deletes the shared again flag for B.
    releaseSend.resolve()
    await runA
    for (let i = 0; i < 20; i += 1) {
      await Promise.resolve()
    }

    // Now release B: it sees an empty snapshot from before the row and checks again.
    releaseBRead.resolve()
    await runB
    drainSpy.mockRestore()

    expect(journal.sentKeys.some((k) => k.deliveryId === 'd-new')).toBe(true)
    const contents = t.sent
      .filter((f) => f.body.msgtype === 'markdown')
      .map((f) => {
        const md = f.body.markdown
        return md && typeof md === 'object' && 'content' in md ? String(md.content) : ''
      })
    expect(contents).toContain('新行')
  })

  it('sends files over the transport present after draining, not the one before draining', async () => {
    const externalId = wecomConversationExternalId({
      botWid: 'ww_bot_001',
      chatId: 'u-owner',
      kind: 'dm'
    })
    const h = makeHarness()
    await h.service.attachBot(
      credentialInput({ botWid: h.botWid, botId: h.botId, ownerUserId: 'u-owner' })
    )
    const oldTransport = h.transports[0]!
    oldTransport.simulateReady()
    await h.service.drainer.drain(h.botWid)

    const filePath = join(h.dir, 'pic.png')
    writeFileSync(filePath, pngBytes())

    // Replace transport while drain is in flight (simulating a reconnect).
    const drainSpy = vi.spyOn(h.service.drainer, 'drain').mockImplementation(async () => {
      const replacement = new HarnessTransport(
        oldTransport.options,
        oldTransport.callbacks,
        () => true
      )
      replacement.state = 'connected'
      h.service.managed.get(h.botWid)!.transport = replacement
      h.transports.push(replacement)
    })

    const res = await h.service.bridge.sendFiles(externalId, 'reply-2', [fileItem(filePath)])
    drainSpy.mockRestore()
    const newTransport = h.transports.at(-1)!
    expect(res).toEqual({ sent: 1 })
    expect(oldTransport.uploads).toHaveLength(0)
    expect(newTransport.uploads).toHaveLength(1)
  })

  it('keeps a retry timer scheduled by a new start() that runs while an earlier stop() is still settling', async () => {
    const timers = vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    try {
      const h = makeHarness({ seedLinks: [{ wecomBotId: 'ww_old_3b' }] })
      await h.service.attachBot(
        credentialInput({ botWid: 'ww_old_3b', botId: h.botId, ownerUserId: 'u-old' })
      )
      const newWid = 'ww_new_3b'
      await h.service.connectWithCredentials({
        botId: h.botId,
        botWid: newWid,
        secret: 'new-s',
        replaceBotWid: 'ww_old_3b'
      })
      await h.store.updateBot(newWid, { ownerUserId: 'u-new' })
      h.service.credentialsCache.set(newWid, (await h.store.getBot(newWid))!)

      // Make an old-generation replacement callback hang inside store.getBot(oldWid) so stop() waits on replacementWork.
      const getBotGate = Promise.withResolvers<void>()
      const getBotStarted = Promise.withResolvers<void>()
      const origGetBot = h.store.getBot.bind(h.store)
      let blockOldLookup = true
      vi.spyOn(h.store, 'getBot').mockImplementation(async (wid) => {
        if (wid === 'ww_old_3b' && blockOldLookup) {
          getBotStarted.resolve()
          await getBotGate.promise
          return null
        }
        return origGetBot(wid)
      })
      // Ensure pendingReplacements survives or re-arm via service map.
      h.service.pendingReplacements.set(newWid, 'ww_old_3b')
      void h.service.runReplacement(h.botId, newWid, h.service.lifecycleGeneration)
      await getBotStarted.promise

      const stoppingGeneration = h.service.lifecycleGeneration
      const stopping = h.service.stop()
      await Promise.resolve()

      // While stop() is still pending on old work, start() reopens the lifecycle and the new
      // generation schedules a retry BEFORE the old stop() finishes (on a wid the restart's own
      // finalize loop is not touching, so only a misbehaving stop() cleanup could drop the timer).
      const otherWid = 'ww_other_timer'
      const restartStarted = h.service.start()
      scheduleWeComReplacementRetry(h.service, h.botId, otherWid, h.service.lifecycleGeneration)
      const newTimer = h.service.replacementTimers.get(otherWid)
      expect(newTimer).toBeDefined()

      blockOldLookup = false
      getBotGate.resolve()
      await Promise.all([stopping, restartStarted])
      expect(stoppingGeneration).not.toBe(h.service.lifecycleGeneration)
      expect(h.service.isStopped).toBe(false)

      // The old stop() settling must not clear or drop the new generation's timer.
      expect(h.service.replacementTimers.get(otherWid)).toBe(newTimer)
      h.service.pendingReplacements.set(otherWid, 'ww_old_3b')
      await vi.advanceTimersByTimeAsync(5_000)
      expect(h.service.replacementTimers.has(otherWid)).toBe(false)
      await h.service.stop()
      expect(h.service.replacementTimers.size).toBe(0)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      timers.useRealTimers()
    }
  })

  it('does not drop a drain requested between the last loop check and the finally cleanup', async () => {
    const externalId = wecomConversationExternalId({
      botWid: 'ww_bot_001',
      chatId: 'u-owner',
      kind: 'dm'
    })
    const h = makeHarness()
    await h.service.attachBot(
      credentialInput({ botWid: h.botWid, botId: h.botId, ownerUserId: 'u-owner' })
    )
    const t = h.transports[0]!
    t.simulateReady()
    await h.service.drainer.drain(h.botWid)

    // Replace the private again Set with a Set subclass that fires a hook when the loop condition
    // reads `has()` and gets false — synchronously inside the loop check, before IIFE return.
    class HookedSet extends Set<string> {
      override has(value: string): boolean {
        const present = super.has(value)
        if (!present && onEmptyHas) {
          const fn = onEmptyHas
          onEmptyHas = null
          fn()
        }
        return present
      }
    }
    let onEmptyHas: (() => void) | null = null
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: private Set replaced with compatible subclass for deterministic ordering
    ;(h.service.drainer as unknown as { again: Set<string> }).again = new HookedSet()

    onEmptyHas = () => {
      // Runs synchronously inside the final `while (this.again.has(...))` check, before cleanup runs.
      h.journal.rows.push(owedRow('wecom:ww_bot_001', 'd-gap', externalId, '微任务间隙入队'))
      void h.service.drainer.drain(h.botWid)
    }
    await h.service.drainer.drain(h.botWid)
    await vi.waitFor(() =>
      expect(h.journal.sentKeys.some((k) => k.deliveryId === 'd-gap')).toBe(true)
    )
  })
})
