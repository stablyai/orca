import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { wecomConversationExternalId, wecomPlaceRef } from '#shared/connectors/wecom-addressing'
import { WatchAudiences } from '../external-conversations/external-conversation-watch-audiences'
import type {
  ConversationEvent,
  ConversationWatchListener
} from '../external-conversations/external-conversation-events'
import { wecomChatActions } from './wecom-actions'
import { WeComBridge } from './wecom-bridge'
import type { WeComBotCredential } from './wecom-credential-store'
import { publishWeComPrompt } from './wecom-prompt-publish'
import { setupWeComTestLifecycle, waitForCondition } from './__tests__/wecom-test-harness'

const FIXED_ISO = new Date(1_770_000_000_000).toISOString()

const { tempDir, makeHarness } = setupWeComTestLifecycle()

const sentMarkdown = (s: { body: Record<string, unknown> }): string => {
  const md = s.body.markdown
  return md && typeof md === 'object' && 'content' in md ? String(md.content) : ''
}

const dmInbound = (
  botWid: string,
  msgid: string,
  sender: string,
  content: string,
  createTime?: number
) => ({
  msgid,
  aibotid: botWid,
  chattype: 'single' as const,
  from: { userid: sender },
  msgtype: 'text',
  text: { content },
  ...(createTime !== undefined ? { create_time: createTime } : {})
})

describe('WeCom bridge repairs (H2, M1, M4, M6)', () => {
  it('H2: concurrent pairing messages from two senders never overwrite the first persisted owner', async () => {
    let updateCalls = 0
    const h = makeHarness({
      configureStore: (store) => {
        const original = store.updateBot.bind(store)
        store.updateBot = (id, patch, expected) => {
          updateCalls += 1
          if (patch.ownerUserId) {
            // Simulate slow disk write on the very first claim to let a concurrent racer enter.
            const gate = Promise.withResolvers<void>()
            queueMicrotask(() => setTimeout(gate.resolve, 0))
            return gate.promise.then(() => original(id, patch, expected))
          }
          return original(id, patch, expected)
        }
      },
      members: []
    })
    const res = await h.service.connectWithCredentials({
      botId: h.botId,
      botWid: h.botWid,
      secret: 'pair-secret'
    })
    expect(res.status).toBe('pending_claim')
    if (res.status !== 'pending_claim') {
      return
    }
    const code = res.code
    const t = h.transports[0]!
    t.simulateInbound(dmInbound(h.botWid, 'pair-msg-alice', 'alice', code))
    t.simulateInbound(dmInbound(h.botWid, 'pair-msg-bob', 'bob', code))

    await waitForCondition(() => h.pairedEvents.length === 1)
    // Give the serialized second claim (chained behind alice's) a chance to attempt a write.
    // ast-grep-ignore: test-no-real-time-wait -- negative assertion that no second owner claim write occurs after async serialization settles
    await new Promise((resolve) => setTimeout(resolve, 80))

    const stored = await h.store.getBot(h.botWid)
    expect(stored?.ownerUserId).toBe('alice')
    expect(h.pairedEvents).toEqual([{ botId: h.botId, botWid: h.botWid, ownerUserId: 'alice' }])
    expect(updateCalls).toBe(1)
    expect(h.bot.wecomBots?.[0]?.ownerWeComUserId).toBe('alice')

    const confirmations = t.sent.filter(
      (s) => s.chatType === 1 && sentMarkdown(s).includes('已绑定为 Orca 主人')
    )
    expect(confirmations).toHaveLength(1)
    expect(confirmations[0]?.chatid).toBe('alice')
  })

  it('M1: duplicate msgid is ignored at handleInbound and handleEvent so pairing confirmation is sent once', async () => {
    const h = makeHarness({ members: [] })
    const res = await h.service.connectWithCredentials({
      botId: h.botId,
      botWid: h.botWid,
      secret: 'secret'
    })
    expect(res.status).toBe('pending_claim')
    if (res.status !== 'pending_claim') {
      return
    }
    const t = h.transports[0]!
    t.simulateInbound(dmInbound(h.botWid, 'dup-msg-1', 'alice', res.code))
    await waitForCondition(() => h.pairedEvents.length === 1)
    // Same msgid redelivered (e.g. WeCom retry after slow ack) after owner already set.
    t.simulateInbound(dmInbound(h.botWid, 'dup-msg-1', 'alice', res.code))
    t.simulateInbound(dmInbound(h.botWid, 'dup-msg-1', 'mallory', '任意消息'))
    // ast-grep-ignore: test-no-real-time-wait -- negative assertion that duplicate/stranger messages deliver no extra seam starts or notices
    await new Promise((resolve) => setTimeout(resolve, 50))

    expect(h.pairedEvents).toHaveLength(1)
    expect(h.service.credentialsCache.get(h.botWid)?.ownerUserId).toBe('alice')
    expect(h.seamCalls.started).toHaveLength(0)
    expect(t.sent.filter((s) => sentMarkdown(s).includes('已绑定为 Orca 主人'))).toHaveLength(1)
    // Stranger reusing a seen msgid is dropped before admission notices.
    const strangerMsgs = t.sent.filter((s) => s.chatid === 'mallory')
    expect(strangerMsgs).toHaveLength(0)

    // Event msgid dedup: template_card_event twice with same msgid produces one hint.
    const promptExt = wecomConversationExternalId({
      botWid: h.botWid,
      chatId: 'alice',
      kind: 'dm'
    })
    h.seamCalls.watchListener!({
      kind: 'prompt',
      conversation: { source: 'wecom', externalId: promptExt },
      worktreeId: 'w1',
      paneKey: 'p1',
      prompt: {
        kind: 'approval',
        promptId: 'pr-ev',
        tool: 'bash',
        raisedBy: 'conversation',
        options: [{ id: 'a', label: 'Allow' }]
      }
    })
    await waitForCondition(() => h.service.bridgeCore.pendingPromptCount() === 1)
    const ev = {
      msgid: 'ev-dup-1',
      aibotid: h.botWid,
      chattype: 'single' as const,
      chatid: 'alice',
      from: { userid: 'alice' },
      msgtype: 'event',
      event: { eventtype: 'template_card_event' }
    }
    await h.service.bridgeCore.handleEvent(h.botWid, ev, 'r1')
    await h.service.bridgeCore.handleEvent(h.botWid, ev, 'r2')
    expect(t.sent.filter((s) => sentMarkdown(s).includes('请直接回复数字序号'))).toHaveLength(1)
  })

  it('M4: numeric prompt answer passes deliveryId and rejects messages created before prompt raisedAt', async () => {
    let currentNow = 1_800_000_000_000
    const h = makeHarness({ now: () => currentNow })
    await h.service.attachBot({
      botWid: h.botWid,
      botId: h.botId,
      secret: 's',
      ownerUserId: 'u-owner'
    })
    await h.service.start()
    const t = h.transports[0]!
    const externalId = wecomConversationExternalId({
      botWid: h.botWid,
      chatId: 'u-owner',
      kind: 'dm'
    })
    h.seamCalls.watchListener!({
      kind: 'prompt',
      conversation: { source: 'wecom', externalId },
      worktreeId: 'w1',
      paneKey: 'p1',
      prompt: {
        kind: 'question',
        promptId: 'pr-time',
        question: 'Pick one',
        raisedBy: 'conversation',
        options: [
          { id: 'opt-1', label: 'First' },
          { id: 'opt-2', label: 'Second' }
        ]
      }
    })
    await waitForCondition(() => h.service.bridgeCore.pendingPromptCount() === 1)

    // Old message created 30s before prompt raisedAt (Unix seconds unit) must not answer the prompt.
    t.simulateInbound(
      dmInbound(h.botWid, 'm-old-sec', 'u-owner', '1', Math.floor((currentNow - 30_000) / 1000))
    )
    // ast-grep-ignore: test-no-real-time-wait -- negative assertion that stale (old) message does not answer the pending prompt
    await new Promise((resolve) => setTimeout(resolve, 40))
    expect(h.seamCalls.answers).toHaveLength(0)
    expect(h.service.bridgeCore.pendingPromptCount()).toBe(1)

    // Old message in Unix ms also rejected.
    t.simulateInbound(dmInbound(h.botWid, 'm-old-ms', 'u-owner', '1', currentNow - 30_000))
    // ast-grep-ignore: test-no-real-time-wait -- negative assertion that stale millisecond-timestamp message also does not answer the prompt
    await new Promise((resolve) => setTimeout(resolve, 40))
    expect(h.seamCalls.answers).toHaveLength(0)

    // Within 5s clock skew (e.g. -3s) is accepted in seconds unit and passes deliveryId.
    t.simulateInbound(
      dmInbound(h.botWid, 'm-fresh-sec', 'u-owner', '2', Math.floor((currentNow - 3_000) / 1000))
    )
    await waitForCondition(() => h.seamCalls.answers.length === 1)
    expect(h.seamCalls.answers[0]?.promptId).toBe('pr-time')
    expect(h.seamCalls.answers[0]?.answer).toEqual({ optionId: 'opt-2' })
    expect(h.seamCalls.answers[0]?.meta?.deliveryId).toBe('m-fresh-sec')
    expect(h.service.bridgeCore.pendingPromptCount()).toBe(0)
  })

  it('M6: attach reports caption sent when file fails after caption succeeded, and skips file when caption post fails', async () => {
    const botWid = 'wid-act-m6'
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test mock/stub implementing only the interface members exercised by this test
    const bot = {
      id: 'orca-b',
      name: 'Bot',
      agent: 'claude',
      wecomBots: [{ wecomBotId: botWid, botName: 'ActionBot', ownerWeComUserId: 'owner-u' }],
      members: [],
      ownerUserId: 'u1',
      createdAt: FIXED_ISO,
      updatedAt: FIXED_ISO
    } as never
    const captionPosted = [true]
    const posts: string[] = []
    let fileResult: { sent: number; failed?: 'rejected'; failedDetail?: string } = {
      sent: 0,
      failed: 'rejected',
      failedDetail: 'WeCom media too large'
    }
    const host = {
      getCredential: async (id: string): Promise<WeComBotCredential | null> =>
        id === botWid
          ? {
              botWid,
              botId: 'orca-b',
              secret: 's',
              ownerUserId: 'owner-u',
              installationId: 'inst-1',
              updatedAt: ''
            }
          : null,
      postMarkdown: async (_externalId: string, text: string) => {
        if (!captionPosted[0]) {
          return false
        }
        posts.push(text)
        return true
      },
      bridge: { sendFiles: async () => fileResult },
      diagnostics: async () => ({ connectionState: 'connected' })
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test mock/stub implementing only the interface members exercised by this test
    const runtime = {
      parts: { bots: { wecomHost: host, getExternalConversationSeam: () => null } }
    } as never

    const filePath = join(tempDir(), 'pic.png')
    writeFileSync(filePath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    const ref = wecomPlaceRef({ botWid, chatId: 'owner-u', kind: 'dm' })

    const failedAfterCaption = await wecomChatActions.act(
      { verb: 'attach', ref, args: { filePath, text: '看这张图' } },
      { bot, runtime, wakingTarget: null, readIsFor: async () => ({ kind: 'owner' }) }
    )
    expect(failedAfterCaption.ok).toBe(false)
    if (!failedAfterCaption.ok) {
      expect(failedAfterCaption.message).toContain('文字说明已发出')
      expect(failedAfterCaption.message).not.toContain('Nothing sent')
      expect(failedAfterCaption.message).not.toContain('Nothing was posted')
    }
    expect(posts).toEqual(['看这张图'])

    // Caption post returns false -> file must not be sent, and an unconfirmed send is uncertain.
    captionPosted[0] = false
    const captionFailed = await wecomChatActions.act(
      { verb: 'attach', ref, args: { filePath, text: '下一张' } },
      { bot, runtime, wakingTarget: null, readIsFor: async () => ({ kind: 'owner' }) }
    )
    expect(captionFailed.ok).toBe(false)
    if (!captionFailed.ok) {
      expect(captionFailed.refusal).toBe('post_uncertain')
      expect(captionFailed.message).not.toContain('Nothing sent')
    }
    expect(posts).toEqual(['看这张图'])
  })

  it('sends a standing pending prompt once when starting watch (snapshot + restated prompt event)', async () => {
    const h = makeHarness()
    await h.service.attachBot({
      botWid: h.botWid,
      botId: h.botId,
      secret: 's',
      ownerUserId: 'u-owner'
    })
    const t = h.transports[0]!
    t.sent.length = 0

    const externalId = wecomConversationExternalId({
      botWid: h.botWid,
      chatId: 'u-owner',
      kind: 'dm'
    })
    const prompt = {
      promptId: 'p-standing',
      kind: 'question' as const,
      question: 'Standing question?',
      raisedBy: 'conversation' as const,
      options: [{ id: 'a', label: 'A' }]
    }
    // Reproduce the real WatchAudiences local-bridge wrapper around a seam that emits
    // an initial snapshot followed synchronously by the standing prompt event.
    const audiences = new WatchAudiences(() => false)
    const shown: string[] = []
    const innerSeam = {
      promptShown: (_key: unknown, promptId: string) => {
        shown.push(promptId)
      },
      watch: (host: { localBridge?: true }, listener: ConversationWatchListener) =>
        audiences.watch(host, listener, (heard) => {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: snapshot fixture carrying only fields read by WeComBridge
          const snapshot = {
            kind: 'snapshot',
            conversations: [
              {
                conversation: { source: 'wecom', externalId },
                paneKey: 'pane-1',
                worktreeId: 'w1',
                prompt
              }
            ]
          } as unknown as ConversationEvent
          heard(snapshot)
          return () => undefined
        })
    }
    const bridge = new WeComBridge({
      getBots: () => h.bots,
      getCredential: (id) => h.service.credentialsCache.get(id),
      updateCredential: async () => null,
      getTransport: (id) => h.service.getTransport(id),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub seam implementing watch + promptShown only
      seam: () => innerSeam as never,
      host: () => ({}),
      stateStore: h.stateStore,
      pairing: {
        ensure: (id) => h.service.pairing.ensure(id),
        matches: (id, text) => h.service.pairing.matches(id, text),
        clear: (id) => h.service.pairing.clear(id)
      },
      now: () => Date.now()
    })
    try {
      bridge.startWatching()
      await waitForCondition(() => shown.length > 0)
      expect(t.sent).toHaveLength(1)
      expect(shown).toEqual(['p-standing'])
    } finally {
      bridge.stopWatching()
    }
  })

  it('scopes prompt retry budget and timers to their owning prompt, not another prompt on the same conversation', async () => {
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
      const externalId = wecomConversationExternalId({
        botWid: h.botWid,
        chatId: 'u-owner',
        kind: 'dm'
      })
      // A's send is still in flight when B starts and fails; A's later success must not clear B's retry.
      const gateA = Promise.withResolvers<void>()
      let aDone = false
      const origSend = t.sendMsg.bind(t)
      t.sendMsg = async (chatid, chatType, body) => {
        const text = sentMarkdown({ body })
        if (text.includes('Question A') && !aDone) {
          await gateA.promise
          aDone = true
        }
        if (text.includes('Question B')) {
          throw new Error('offline B')
        }
        return origSend(chatid, chatType, body)
      }
      const ctx = {
        pendingPrompts: new Map(),
        retries: new Map(),
        timers: new Map(),
        inFlight: new Map(),
        getCredential: (id: string) => h.service.credentialsCache.get(id),
        getTransport: (id: string) => h.service.getTransport(id),
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fake seam supplies promptShown exercised here
        seam: () => h.seam as never,
        now: () => Date.now()
      }
      const promptA = {
        promptId: 'p-a',
        kind: 'question' as const,
        question: 'Question A',
        options: [{ id: '1', label: '1' }]
      }
      const promptB = { ...promptA, promptId: 'p-b', question: 'Question B' }

      const sendA = publishWeComPrompt(ctx, externalId, promptA)
      await vi.waitFor(() =>
        expect(ctx.pendingPrompts.get(externalId)?.prompt.promptId).toBe('p-a')
      )
      await publishWeComPrompt(ctx, externalId, promptB)
      expect(ctx.timers.size).toBe(1)

      gateA.resolve()
      await sendA
      // B is still undelivered and its retry timer must still be scheduled.
      expect(ctx.timers.size).toBe(1)

      // Exhaust B's retries on its timer, then a fresh prompt C must get its own retry budget.
      await vi.advanceTimersByTimeAsync(10_000)
      expect(ctx.retries.get(`${externalId}\0p-b`)).toBe(3)
      const promptC = { ...promptA, promptId: 'p-c', question: 'Question C' }
      t.sendMsg = async () => {
        throw new Error('offline C')
      }
      await publishWeComPrompt(ctx, externalId, promptC)
      expect(ctx.retries.get(`${externalId}\0p-c`)).toBe(1)
      expect(ctx.timers.size).toBe(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps prompt B retry timer alive when delayed answered event closes prompt A', async () => {
    vi.useFakeTimers()
    let listener: ConversationWatchListener | undefined
    let bridge: WeComBridge | undefined
    try {
      const h = makeHarness()
      await h.service.attachBot({
        botWid: h.botWid,
        botId: h.botId,
        secret: 's',
        ownerUserId: 'u-owner'
      })
      const t = h.transports[0]!
      let failB = true
      t.failSend = (body) => {
        if (failB && sentMarkdown({ body }).includes('Question B')) {
          return new Error('offline B')
        }
        return null
      }
      const externalId = wecomConversationExternalId({
        botWid: h.botWid,
        chatId: 'u-owner',
        kind: 'dm'
      })
      const promptA = {
        promptId: 'p-close-a',
        kind: 'question' as const,
        question: 'Question A',
        raisedBy: 'conversation' as const,
        options: [{ id: '1', label: '1' }]
      }
      const promptB = { ...promptA, promptId: 'p-close-b', question: 'Question B' }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub seam implementing watch + promptShown only
      const stubSeam = {
        watch: (_host: unknown, l: ConversationWatchListener) => {
          listener = l
          return () => undefined
        },
        promptShown: () => undefined
      } as never
      bridge = new WeComBridge({
        getBots: () => h.bots,
        getCredential: (id) => h.service.credentialsCache.get(id),
        updateCredential: async () => null,
        getTransport: (id) => h.service.getTransport(id),
        seam: () => stubSeam,
        host: () => ({}),
        stateStore: h.stateStore,
        pairing: {
          ensure: (id) => h.service.pairing.ensure(id),
          matches: (id, text) => h.service.pairing.matches(id, text),
          clear: (id) => h.service.pairing.clear(id)
        },
        now: () => Date.now()
      })
      bridge.startWatching()
      const emitPrompt = (prompt: typeof promptA, extra: Record<string, unknown> = {}) => {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: prompt event fixture carrying only fields read by WeComBridge
        const event = {
          kind: 'prompt',
          conversation: { source: 'wecom', externalId },
          worktreeId: 'w1',
          paneKey: 'p1',
          prompt,
          ...extra
        } as unknown as ConversationEvent
        listener!(event)
      }

      emitPrompt(promptA)
      await vi.advanceTimersByTimeAsync(0)
      emitPrompt(promptB)
      await vi.advanceTimersByTimeAsync(0)
      expect(t.sent.filter((s) => sentMarkdown(s).includes('Question B'))).toHaveLength(0)

      // Prompt A's delayed answered event arrives after B failed and scheduled its retry.
      emitPrompt(promptA, { answered: true })
      failB = false
      await vi.advanceTimersByTimeAsync(3_100)
      expect(t.sent.filter((s) => sentMarkdown(s).includes('Question B'))).toHaveLength(1)
    } finally {
      bridge?.stopWatching()
      vi.useRealTimers()
    }
  })
})
