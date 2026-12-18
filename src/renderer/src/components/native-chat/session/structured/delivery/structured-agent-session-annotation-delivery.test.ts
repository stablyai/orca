import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  mocks,
  SESSION,
  target,
  deferredCalls,
  okSubmission,
  flush,
  send,
  sendCalls
} from '@/components/native-chat/session/structured/delivery/structured-agent-session-message-sender.test-fixture'
import type { StructuredAgentSessionAttachmentPreparationControls } from '@/components/native-chat/session/structured/delivery/structured-agent-session-send-slot'
import {
  resetStructuredAgentSessionSendsForTests,
  sendStructuredAgentSessionMessage,
  stopStructuredAgentSessionSends
} from '@/components/native-chat/session/structured/delivery/structured-agent-session-message-sender'
import { getStructuredAgentSessionPendingSends } from '@/components/native-chat/session/structured/delivery/structured-agent-session-pending-sends'
import { noteStructuredAgentSessionFence } from '@/components/native-chat/session/structured/delivery/structured-agent-session-send-attempt'

describe('structured agent session annotation delivery handoff', () => {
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
  })

  it('preserves annotation scope when handing back a send cancelled during attachment preparation', async () => {
    const prepareAttachments = <T extends { text: string }>(
      _input: T,
      _isCurrent: () => boolean,
      _controls?: StructuredAgentSessionAttachmentPreparationControls
    ) => new Promise<T>(() => {})

    const uploading = send('Draft\n\n> Quoted.\n\nComment.', { prepareAttachments })
    await flush()
    expect(sendCalls()).toBe(0)

    stopStructuredAgentSessionSends(SESSION)
    expect(await uploading.outcome).toBe('returned')
    expect(mocks.handBack).toHaveBeenCalledTimes(1)
    expect(mocks.handBack.mock.calls[0]?.[6]).toBe(JSON.stringify(['structured', target, SESSION]))
  })

  it('returns an unissued non-upload chained send on pagehide without touching an issued predecessor', async () => {
    const listeners = new Map<string, Set<() => void>>()
    vi.stubGlobal('window', {
      addEventListener: (event: string, listener: () => void) => {
        const set = listeners.get(event) ?? new Set()
        set.add(listener)
        listeners.set(event, set)
      },
      removeEventListener: (event: string, listener: () => void) => {
        listeners.get(event)?.delete(listener)
      }
    })
    try {
      const calls = deferredCalls()
      const first = send('first issued')
      await flush()
      expect(calls).toHaveLength(1)
      const second = send('second chained')
      await flush()
      expect(calls).toHaveLength(1)

      for (const listener of listeners.get('pagehide') ?? []) {
        listener()
      }
      expect(await second.outcome).toBe('returned')
      expect(mocks.handBack).toHaveBeenCalledTimes(1)
      expect(mocks.handBack.mock.calls[0]?.[1]).toBe(second.clientMessageId)
      expect(mocks.handBack.mock.calls[0]?.[6]).toBe(
        JSON.stringify(['structured', target, SESSION])
      )
      expect(getStructuredAgentSessionPendingSends(SESSION).map((e) => e.clientMessageId)).toEqual([
        first.clientMessageId
      ])

      calls[0]!.resolve(okSubmission(first.clientMessageId, 'accepted'))
      expect(await first.outcome).toBe('recorded')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('aborts direct and chained send admission when onCreated refuses reservation', async () => {
    const calls = deferredCalls()
    const directRefused = sendStructuredAgentSessionMessage({
      sessionId: SESSION,
      target,
      text: 'blocked direct',
      onCreated: () => false
    })
    expect(directRefused).toBeNull()
    expect(calls).toHaveLength(0)
    expect(getStructuredAgentSessionPendingSends(SESSION)).toEqual([])

    const first = send('in flight')
    await flush()
    expect(calls).toHaveLength(1)

    const chainedRefused = sendStructuredAgentSessionMessage({
      sessionId: SESSION,
      target,
      text: 'blocked chained',
      onCreated: () => false
    })
    expect(chainedRefused).toBeNull()
    expect(getStructuredAgentSessionPendingSends(SESSION).map((e) => e.clientMessageId)).toEqual([
      first.clientMessageId
    ])

    calls[0]!.resolve(okSubmission(first.clientMessageId, 'accepted'))
    expect(await first.outcome).toBe('recorded')
  })
})
