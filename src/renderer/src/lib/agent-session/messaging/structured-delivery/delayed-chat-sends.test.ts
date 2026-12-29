import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  mocks,
  SESSION,
  target,
  deferredCalls,
  okSubmission,
  flush,
  send,
  phases
} from './structured-agent-session-message-sender.test-fixture'
import { restoreChatTimers, scheduleChatSend } from './delayed-chat-sends'
import type { ChatTimerRecord, TimerStore } from './delayed-chat-storage'
import {
  chatSendTimers,
  getStructuredAgentSessionPendingSends
} from '../structured-agent-session-pending-sends'
import { noteStructuredAgentSessionFence } from '../structured-agent-session-send-attempt'
import {
  resetStructuredAgentSessionSendsForTests,
  stopStructuredAgentSessionSends
} from './structured-agent-session-message-sender'

function armTimer(store: TimerStore, text: string, ms = 15000) {
  return scheduleChatSend(
    { sessionId: SESSION, target, text, delayed: { epoch: 'original', agent: 'codex' } },
    ms,
    store
  )
}

function timerStore(): TimerStore {
  const values = new Map<string, ChatTimerRecord>()
  return {
    load: async () => [...values.values()],
    read: async (id) => values.get(id),
    replace: async (before, next) => {
      const id = before?.id ?? next!.id
      if (
        values.get(id)?.revision !== before?.revision ||
        values.get(id)?.claimId !== before?.claimId
      ) {
        return false
      }
      if (next) {
        values.set(id, structuredClone(next))
      } else {
        values.delete(id)
      }
      return true
    }
  }
}

describe('delayed chat sends', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    mocks.call.mockReset()
    mocks.handBack.mockClear()
    mocks.compatible.mockReset()
    mocks.compatible.mockResolvedValue(undefined)
    noteStructuredAgentSessionFence(SESSION, 4)
  })
  afterEach(() => {
    resetStructuredAgentSessionSendsForTests()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it.each(['stop', 'detach', 'cancel'] as const)(
    'honors %s while a timer claim is being written',
    async (action) => {
      deferredCalls()
      const store = timerStore()
      const row = await armTimer(store, 'review', 15000)
      const gate = Promise.withResolvers<void>()
      const replace = store.replace
      store.replace = async (before, next) => {
        if (next?.state === 'sending') {
          await gate.promise
        }
        return replace(before, next)
      }
      const delivery = row!.sendNow()
      const cancellation = action === 'cancel' ? row!.cancel() : undefined
      if (action === 'stop') {
        stopStructuredAgentSessionSends(SESSION)
      } else if (action === 'detach') {
        row!.detach()
      }
      gate.resolve()
      await vi.advanceTimersByTimeAsync(0)
      expect(phases()).toEqual([])
      await delivery
      if (cancellation) {
        expect(await cancellation).toBe(true)
        expect(await store.load()).toEqual([])
        expect(chatSendTimers(SESSION)).toEqual([])
        return
      }
      expect(await store.load()).toMatchObject([{ state: 'held', text: 'review' }])
      if (action === 'detach') {
        expect(chatSendTimers(SESSION)).toEqual([])
        await restoreChatTimers(SESSION, target, store)
      }
      expect(await chatSendTimers(SESSION)[0].save('retry', 5000)).toBe(true)
    }
  )

  it('never sends after Stop when saving the pause fails, including on restore', async () => {
    deferredCalls()
    const store = timerStore()
    await armTimer(store, 'stopped', 1000)
    const replace = store.replace
    store.replace = async (before, next) => {
      if (next?.state === 'held') {
        throw new Error('pause failed')
      }
      return replace(before, next)
    }
    stopStructuredAgentSessionSends(SESSION)
    await flush()
    expect(chatSendTimers(SESSION)[0].state).toBe('held')
    await vi.advanceTimersByTimeAsync(1500)
    expect(phases()).toEqual([])
    chatSendTimers(SESSION)[0].detach()
    store.replace = replace
    await restoreChatTimers(SESSION, target, store)
    expect(chatSendTimers(SESSION)[0].state).toBe('held')
    expect(await chatSendTimers(SESSION)[0].save('rescheduled', 1000)).toBe(true)
    await vi.advanceTimersByTimeAsync(1000)
    expect(phases()).toEqual(['rescheduled:sending'])
  })

  it('does not resurrect an aborted insert when cleanup fails', async () => {
    deferredCalls()
    const store = timerStore()
    const replace = store.replace
    store.replace = async (before, next) => {
      if (!next) {
        throw new Error('rollback failed')
      }
      const saved = await replace(before, next)
      if (!before) {
        stopStructuredAgentSessionSends(SESSION)
      }
      return saved
    }
    await expect(armTimer(store, 'withdrawn', 1000)).rejects.toThrow('rollback failed')
    await restoreChatTimers(SESSION, target, store)
    await vi.advanceTimersByTimeAsync(1500)
    expect(phases()).toEqual([])
    store.replace = replace
    await restoreChatTimers(SESSION, target, store)
    expect(await store.load()).toEqual([])
    expect(chatSendTimers(SESSION)).toEqual([])
  })

  it('keeps a recorded message inspectable without replay after failed storage cleanup', async () => {
    const calls = deferredCalls()
    const store = timerStore()
    const row = await armTimer(store, 'recorded', 15000)
    const replace = store.replace
    store.replace = async (before, next) => {
      if (!next) {
        throw new Error('transaction aborted')
      }
      return replace(before, next)
    }
    const delivery = row!.sendNow()
    await vi.advanceTimersByTimeAsync(0)
    const id = getStructuredAgentSessionPendingSends(SESSION)[0].clientMessageId
    calls[0].resolve(okSubmission(id, 'accepted'))
    await delivery
    expect(chatSendTimers(SESSION)).toMatchObject([{ state: 'unknown', text: 'recorded' }])
    await chatSendTimers(SESSION)[0].sendNow()
    expect(phases()).toEqual([])
    store.replace = replace
    await chatSendTimers(SESSION)[0].cancel()
    expect(await store.load()).toEqual([])
  })

  it('resumes an abandoned editor only for the revision it paused, unless Stop intervened', async () => {
    const store = timerStore()
    const original = await armTimer(store, 'original', 15000)
    const editor = new AbortController()
    const opening = original!.pause(editor.signal)
    editor.abort()
    await opening
    await flush()
    const [resumed] = chatSendTimers(SESSION)
    expect(resumed).toMatchObject({ state: 'armed', text: 'original', dueAt: original!.dueAt })
    const reopened = new AbortController()
    await resumed.pause(reopened.signal)
    stopStructuredAgentSessionSends(SESSION)
    reopened.abort()
    await flush()
    expect(await store.load()).toMatchObject([{ state: 'held', text: 'original' }])
  })

  it('restores a rescheduled draft once, without reviving its previous text or deadline', async () => {
    deferredCalls()
    const store = timerStore()
    const original = await armTimer(store, 'old', 15000)
    expect(await original!.pause()).toBe(true)
    await vi.advanceTimersByTimeAsync(16000)
    expect(phases()).toEqual([])
    expect(await chatSendTimers(SESSION)[0].save('edited', 5000)).toBe(true)
    chatSendTimers(SESSION)[0].detach()
    await restoreChatTimers(SESSION, target, store)
    await restoreChatTimers(SESSION, target, store)
    expect(chatSendTimers(SESSION)).toMatchObject([{ state: 'armed', text: 'edited' }])
    await original!.sendNow()
    expect(phases()).toEqual([])
    await vi.advanceTimersByTimeAsync(5000)
    await flush()
    expect(await store.load()).toMatchObject([{ state: 'sending', text: 'edited' }])
    expect(phases()).toEqual(['edited:sending'])
  })

  it('restores prepared attachment paths and leaves a claimed send alone after a restart', async () => {
    deferredCalls()
    const store = timerStore()
    const input = {
      sessionId: SESSION,
      target,
      text: 'see image',
      delayed: { epoch: 'original', agent: 'codex' },
      prepareAttachments: async () => ({
        text: 'see image',
        attachments: [{ path: '/uploaded/image.png', previewUri: 'preview' }]
      })
    }
    const timer = await scheduleChatSend(input, 1000, store)
    timer!.detach()
    await restoreChatTimers(SESSION, target, store)
    await vi.advanceTimersByTimeAsync(1000)
    await flush()
    const first = getStructuredAgentSessionPendingSends(SESSION)
    expect(first[0].body.blocks).toContainEqual(
      expect.objectContaining({ type: 'image-ref', path: '/uploaded/image.png' })
    )
    chatSendTimers(SESSION)[0].detach()
    await restoreChatTimers(SESSION, target, store)
    expect(chatSendTimers(SESSION)[0].state).toBe('unknown')
    await vi.advanceTimersByTimeAsync(1000)
    expect(phases()).toEqual(['see image:sending'])
  })

  it('cannot arm a delayed draft after Stop while its attachments are still being prepared', async () => {
    const store = timerStore()
    const { promise, resolve } = Promise.withResolvers<{ text: string }>()
    const pending = scheduleChatSend(
      {
        sessionId: SESSION,
        target,
        text: 'old',
        delayed: { epoch: 'original', agent: 'codex' },
        prepareAttachments: () => promise
      },
      1000,
      store
    )
    stopStructuredAgentSessionSends(SESSION)
    resolve({ text: 'prepared' })
    await pending
    expect(await store.load()).toEqual([])
    expect(chatSendTimers(SESSION)).toEqual([])
  })

  it('holds a missed deadline after restart and never restores a cancelled draft', async () => {
    const store = timerStore()
    const row = await armTimer(store, 'missed', 1000)
    row!.detach()
    await vi.advanceTimersByTimeAsync(2000)
    await restoreChatTimers(SESSION, target, store)
    expect(chatSendTimers(SESSION)[0]).toMatchObject({ text: 'missed', state: 'held' })
    expect(phases()).toEqual([])
    await chatSendTimers(SESSION)[0].cancel()
    await restoreChatTimers(SESSION, target, store)
    expect(chatSendTimers(SESSION)).toEqual([])
  })

  it('does not deliver twice when Send now races the deadline or send a cancelled draft', async () => {
    deferredCalls()
    const input = { sessionId: SESSION, target, delayed: { epoch: 'original', agent: 'codex' } }
    const store = timerStore()
    const first = await scheduleChatSend({ ...input, text: 'first' }, 15000, store)
    const second = await scheduleChatSend({ ...input, text: 'second' }, 15000, store)
    expect(first).not.toBeNull()
    await second!.cancel()
    await scheduleChatSend({ ...input, text: 'due' }, 15000, store)
    send('now')
    expect(phases()).toEqual(['now:sending'])
    first!.sendNow()
    await vi.advanceTimersByTimeAsync(15000)
    first!.sendNow()
    expect(phases()).toEqual(['now:sending', 'first:sending', 'due:sending'])
    expect(getStructuredAgentSessionPendingSends(SESSION)[2]).toMatchObject({
      delivery: 'queue-if-active',
      delayed: { epoch: 'original', agent: 'codex' }
    })
  })

  it('keeps a timer for review if a previous send blocks dispatch across sleep', async () => {
    const calls = deferredCalls()
    const store = timerStore()
    const row = await armTimer(store, 'expired', 1000)
    const earlier = send('earlier')
    await vi.advanceTimersByTimeAsync(1000)
    await flush()
    expect(phases()).toEqual(['earlier:sending', 'expired:sending'])
    vi.setSystemTime(Date.now() + 61000)
    calls[0].resolve(okSubmission(earlier.clientMessageId, 'accepted'))
    await earlier.outcome
    await vi.advanceTimersByTimeAsync(0)
    expect(await store.load()).toMatchObject([{ id: row!.id, state: 'held', text: 'expired' }])
    expect(phases()).toEqual([])
  })

  it.each(['removed', 'replaced', 'reclaimed'] as const)(
    'does not deliver a claim %s in another window while waiting behind an earlier RPC',
    async (action) => {
      const calls = deferredCalls()
      const store = timerStore()
      const earlier = send('earlier')
      await armTimer(store, 'withdrawn', 1000)
      await vi.advanceTimersByTimeAsync(1000)
      const [claimed] = await store.load()
      expect(claimed.state).toBe('sending')
      expect(phases()).toEqual(['earlier:sending', 'withdrawn:sending'])
      const next =
        action === 'removed'
          ? null
          : {
              ...claimed,
              revision: action === 'reclaimed' ? claimed.revision : claimed.revision + 1,
              claimId: 'other-window'
            }
      await store.replace(claimed, next)
      calls[0].resolve(okSubmission(earlier.clientMessageId, 'accepted'))
      await earlier.outcome
      await vi.advanceTimersByTimeAsync(0)
      expect(phases()).toEqual([])
      expect(await store.load()).toEqual(next ? [next] : [])
    }
  )

  it('honors dismissal in another window during remote host checks after a chain wait', async () => {
    const calls = deferredCalls()
    const store = timerStore()
    const earlier = send('earlier')
    const checking = Promise.withResolvers<void>()
    const started = Promise.withResolvers<void>()
    mocks.compatible.mockImplementationOnce(() => {
      started.resolve()
      return checking.promise
    })
    await scheduleChatSend(
      {
        sessionId: SESSION,
        target: { kind: 'environment', environmentId: 'env-1' },
        delayed: { epoch: 'original', agent: 'codex' },
        text: 'withdrawn'
      },
      1000,
      store
    )
    await vi.advanceTimersByTimeAsync(1000)
    calls[0].resolve(okSubmission(earlier.clientMessageId, 'accepted'))
    await started.promise
    const [claimed] = await store.load()
    expect(await store.replace(claimed, null)).toBe(true)
    checking.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(phases()).toEqual([])
    expect(await store.load()).toEqual([])
    expect(chatSendTimers(SESSION)).toEqual([])
  })

  it('keeps the message held when Stop races the last write before RPC issue', async () => {
    deferredCalls()
    const store = timerStore()
    const gate = Promise.withResolvers<void>()
    const started = Promise.withResolvers<void>()
    const replace = store.replace
    store.replace = async (before, next) => {
      if (next?.issued) {
        started.resolve()
        await gate.promise
      }
      return replace(before, next)
    }
    const timer = await armTimer(store, 'stopped')
    const delivery = timer!.sendNow()
    await started.promise
    stopStructuredAgentSessionSends(SESSION)
    gate.resolve()
    await delivery
    expect(phases()).toEqual([])
    expect(await store.load()).toMatchObject([{ state: 'held', text: 'stopped' }])
    expect(chatSendTimers(SESSION)[0].state).toBe('held')
  })

  it('rejects a stale dismissal once the send wins the final storage transaction', async () => {
    const calls = deferredCalls()
    const store = timerStore()
    const replace = store.replace
    let claimed: ChatTimerRecord | undefined
    store.replace = async (before, next) => {
      if (next?.state === 'sending' && !claimed) {
        claimed = next
      }
      return replace(before, next)
    }
    await armTimer(store, 'issued', 1000)
    await vi.advanceTimersByTimeAsync(1000)
    expect(await store.replace(claimed!, null)).toBe(false)
    expect(await store.load()).toMatchObject([{ issued: true, text: 'issued' }])
    const [pending] = getStructuredAgentSessionPendingSends(SESSION)
    calls[0].resolve(okSubmission(pending.clientMessageId, 'accepted'))
    await vi.advanceTimersByTimeAsync(0)
    expect(await store.load()).toEqual([])
    expect(chatSendTimers(SESSION)).toEqual([])
  })

  it('withdraws an insert when Stop lands between the commit and publication', async () => {
    deferredCalls()
    const store = timerStore()
    const replace = store.replace
    store.replace = (before, next) => {
      const result = replace(before, next)
      if (!before) {
        void result.then(() => {}).then(() => stopStructuredAgentSessionSends(SESSION))
      }
      return result
    }
    const timer = await armTimer(store, 'unpublished', 1000)
    expect(timer).toBeNull()
    await vi.advanceTimersByTimeAsync(1000)
    expect(phases()).toEqual([])
    expect(await store.load()).toEqual([])
  })

  it.each(['hold', 'cancel'] as const)(
    'keeps a failed %s recoverable when both writes fail',
    async (action) => {
      vi.stubGlobal('localStorage', {
        setItem() {
          throw new Error('quota')
        },
        getItem() {
          return null
        }
      })
      const store = timerStore()
      const row = await armTimer(store, 'unsaved', 1000)
      const replace = store.replace
      store.replace = async () => {
        throw new Error('unavailable')
      }
      if (action === 'hold') {
        stopStructuredAgentSessionSends(SESSION)
      } else {
        await row!.cancel()
      }
      await vi.advanceTimersByTimeAsync(1500)
      const [held] = chatSendTimers(SESSION)
      expect(held.state).toBe('held')
      expect(held.unsaved?.intent).toBe(action)
      expect(phases()).toEqual([])
      store.replace = replace
      await held.unsaved!.retry()
      expect((await store.load()).map((r) => r.state)).toEqual(action === 'hold' ? ['held'] : [])
      expect(chatSendTimers(SESSION)[0]?.unsaved).toBeUndefined()
    }
  )
})
