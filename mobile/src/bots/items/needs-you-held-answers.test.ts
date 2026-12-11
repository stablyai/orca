import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MobileWorkerApproval } from '../../session/native-chat/input/prompts/use-mobile-worker-approvals'
import {
  getWorkerApprovalStream,
  publishWorkerApprovalStream,
  unpublishWorkerApprovalStream
} from './worker-approval-stream-store'

vi.mock('react-native', () => ({
  AppState: { addEventListener: () => ({ remove: () => {} }) }
}))

const {
  flushNeedsYouAnswers,
  holdNeedsYouAnswer,
  isNeedsYouAskHidden,
  NEEDS_YOU_HOLD_MS,
  useNeedsYouAnswersOwner
} = await import('./needs-you-held-answers')

afterEach(() => {
  vi.useRealTimers()
})

function workerApprovalEntry(approvalId: string): MobileWorkerApproval {
  return {
    at: '2026-12-02T00:00:00Z',
    worker: {
      label: 'Worker',
      partyKey: 'dispatch:d1',
      role: 'worker',
      agentKind: 'claude',
      status: 'running'
    },
    approval: {
      v: 1,
      approvalId,
      state: 'open',
      worker: { handle: 'w1', dispatchId: 'd1', taskId: 't1' },
      summary: { title: 'Allow Bash?', tool: 'Bash', detail: 'echo hi', reason: null },
      allowedActions: ['allow', 'deny']
    }
  }
}

describe('held Needs you answers', () => {
  it('sends each answer exactly once unless it was undone', async () => {
    vi.useFakeTimers()
    const sends: string[] = []
    const send =
      (name: string, failure: string | null = null) =>
      async () => {
        sends.push(name)
        return failure
      }

    holdNeedsYouAnswer('chat:a', send('undone')).undo()
    holdNeedsYouAnswer('item:b', send('timed'))
    await vi.advanceTimersByTimeAsync(NEEDS_YOU_HOLD_MS)
    // A second hold sends the one before it at once: its Undo toast is gone.
    holdNeedsYouAnswer('chat:c', send('replaced'))
    holdNeedsYouAnswer('chat:d', send('failed', 'offline'))
    await flushNeedsYouAnswers()
    await flushNeedsYouAnswers()
    await vi.advanceTimersByTimeAsync(NEEDS_YOU_HOLD_MS * 2)

    expect(sends).toEqual(['timed', 'replaced', 'failed'])
  })

  it('defers a flushed answer failure while a second answer Undo is still armed', async () => {
    vi.useFakeTimers()
    const toasts: string[] = []
    let finishA!: (failure: string) => void
    function Owner() {
      useNeedsYouAnswersOwner(true, (message) => toasts.push(message))
      return null
    }
    let renderer!: ReturnType<typeof create>
    act(() => {
      renderer = create(createElement(Owner))
    })
    toasts.length = 0
    holdNeedsYouAnswer('chat:a', () => new Promise<string>((resolve) => (finishA = resolve)))
    const second = holdNeedsYouAnswer('chat:b', async () => null)
    finishA('A failed')
    await Promise.resolve()
    await Promise.resolve()
    expect(toasts).toEqual([])
    expect(second.undo()).toBe(true)
    expect(toasts).toEqual(['A failed'])
    act(() => renderer.unmount())
  })

  it('immediately shows a same-timestamp second worker approval instead of hiding it for 30s', async () => {
    vi.useFakeTimers()
    const pub = Symbol('pub')
    const askKey = 'worker:w1@1000'
    const worker = { coordinator: 'coord-1', dispatchId: 'd1' }
    publishWorkerApprovalStream('coord-1', pub, {
      open: [workerApprovalEntry('apr-1')],
      answer: async () => null
    })
    holdNeedsYouAnswer(askKey, async () => null, {
      workerApproval: { approvalId: 'apr-1', coordinatorSessionId: 'coord-1', dispatchId: 'd1' }
    })
    expect(isNeedsYouAskHidden(askKey, worker)).toBe(true)
    await vi.advanceTimersByTimeAsync(NEEDS_YOU_HOLD_MS)
    // First approval sent and closed; row stays hidden while chatTree catches up.
    publishWorkerApprovalStream('coord-1', pub, { open: [], answer: async () => null })
    expect(isNeedsYouAskHidden(askKey, worker)).toBe(true)
    // A second approval opens with the same worker timestamp: row immediately reappears.
    publishWorkerApprovalStream('coord-1', pub, {
      open: [workerApprovalEntry('apr-2')],
      answer: async () => null
    })
    expect(isNeedsYouAskHidden(askKey, worker)).toBe(false)
    unpublishWorkerApprovalStream('coord-1', pub)
  })

  it('keeps the most recently published surviving stream entry when a sibling unmounts', () => {
    const first = Symbol('first')
    const second = Symbol('second')
    const third = Symbol('third')
    const fresherFirst = { open: [workerApprovalEntry('apr-2')], answer: async () => null }
    const olderSecond = { open: [workerApprovalEntry('apr-1')], answer: async () => null }
    publishWorkerApprovalStream('coord-shared', first, { open: [], answer: async () => null })
    publishWorkerApprovalStream('coord-shared', second, olderSecond)
    publishWorkerApprovalStream('coord-shared', first, fresherFirst)
    publishWorkerApprovalStream('coord-shared', third, { open: [], answer: async () => null })
    unpublishWorkerApprovalStream('coord-shared', third)
    expect(getWorkerApprovalStream('coord-shared')).toBe(fresherFirst)
    unpublishWorkerApprovalStream('coord-shared', first)
    expect(getWorkerApprovalStream('coord-shared')).toBe(olderSecond)
    unpublishWorkerApprovalStream('coord-shared', second)
    expect(getWorkerApprovalStream('coord-shared')).toBeUndefined()
  })
})
