// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentSessionHistoryResult } from '../../../../../../../shared/agent-session/agent-session-wire'
import { useStructuredAgentSessionHistoryWindow } from './use-structured-agent-session-history-window'

const callMock = vi.fn()
vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession: (...args: unknown[]) => callMock(...args)
}))

afterEach(() => {
  cleanup()
  callMock.mockReset()
})

const PAGE: AgentSessionHistoryResult = {
  ok: true,
  page: {
    sessionId: 's1',
    epoch: 'e1',
    direction: 'before',
    items: [
      {
        itemId: 'm1',
        revision: 1,
        sequence: 1,
        observedAt: 1,
        turnScope: { kind: 'thread' },
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'needle' }] }
      }
    ],
    removedItemIds: [],
    submissions: [],
    window: {
      oldest: { epoch: 'e1', sequence: 1 },
      newest: { epoch: 'e1', sequence: 1 },
      nextCursor: { epoch: 'e1', sequence: 1 }
    },
    hasOlder: false,
    hasNewer: false
  }
}

function mount() {
  let latest!: ReturnType<typeof useStructuredAgentSessionHistoryWindow>
  function Harness() {
    latest = useStructuredAgentSessionHistoryWindow({ kind: 'local' }, 's1', 'e1')
    return null
  }
  render(<Harness />)
  return () => latest
}

function beginCheckpoint(current: ReturnType<typeof mount>) {
  const results: NonNullable<
    ReturnType<ReturnType<typeof useStructuredAgentSessionHistoryWindow>['beginQuestionLive']>
  >[] = []
  act(() => {
    const checkpoint = current().beginQuestionLive()
    if (checkpoint) {
      results.push(checkpoint)
    }
  })
  const checkpoint = results[0]
  if (!checkpoint) {
    throw new Error('Expected a question history checkpoint')
  }
  return checkpoint
}

it('does not show the history window when open is aborted or superseded before resolving', async () => {
  const first = Promise.withResolvers<AgentSessionHistoryResult>()
  const second = Promise.withResolvers<AgentSessionHistoryResult>()
  callMock.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)

  const current = mount()
  const controller = new AbortController()
  let firstOpened!: Promise<boolean>
  act(() => {
    firstOpened = current().open(1, controller.signal)
  })
  controller.abort()
  await act(async () => {
    first.resolve(PAGE)
    expect(await firstOpened).toBe(false)
  })
  expect(current().state).toBeNull()

  let secondOpened!: Promise<boolean>
  act(() => {
    secondOpened = current().open(1)
    current().returnToLive()
  })
  await act(async () => {
    second.resolve(PAGE)
    expect(await secondOpened).toBe(false)
  })
  expect(current().state).toBeNull()
})

it('restores only the still-current question checkpoint in a fresh generation', async () => {
  callMock.mockResolvedValue(PAGE)
  const current = mount()
  await act(async () => {
    expect(await current().open(1)).toBe(true)
  })
  const before = current().state
  const prior = current().generation
  const firstCheckpoint = beginCheckpoint(current)
  expect(current().state).toBeNull()
  let restored: number | null = null
  act(() => {
    restored = firstCheckpoint.restore()
  })
  expect(restored).toBeGreaterThan(prior)
  expect(current().state).toBe(before)
  expect(firstCheckpoint.restore()).toBeNull()
  const secondCheckpoint = beginCheckpoint(current)
  act(() => {
    current().returnToLive()
  })
  expect(secondCheckpoint.restore()).toBeNull()
})

it('invalidates a checkpoint when another history open starts or the epoch changes', async () => {
  callMock.mockResolvedValue(PAGE)
  let latest!: ReturnType<typeof useStructuredAgentSessionHistoryWindow>
  function Harness({ epoch }: { epoch: string }) {
    latest = useStructuredAgentSessionHistoryWindow({ kind: 'local' }, 's1', epoch)
    return null
  }
  const view = render(<Harness epoch="e1" />)
  const current = () => latest
  await act(async () => {
    expect(await current().open(1)).toBe(true)
  })
  const first = beginCheckpoint(current)
  const laterPage = Promise.withResolvers<AgentSessionHistoryResult>()
  callMock.mockReturnValueOnce(laterPage.promise)
  let later!: Promise<boolean>
  act(() => {
    later = current().open(1)
  })
  expect(first.restore()).toBeNull()
  await act(async () => {
    laterPage.resolve(PAGE)
    expect(await later).toBe(true)
  })
  const second = beginCheckpoint(current)
  view.rerender(<Harness epoch="e2" />)
  expect(second.restore()).toBeNull()
  expect(current().state).toBeNull()
})

const older = (sequence: number, hasOlder: boolean): AgentSessionHistoryResult => {
  if (!PAGE.ok) {
    throw new Error('page expected')
  }
  const cursor = { epoch: 'e1', sequence }
  return {
    ok: true,
    page: {
      ...PAGE.page,
      items: PAGE.page.items.map((item) => ({ ...item, itemId: `m${sequence}`, sequence })),
      window: { oldest: cursor, newest: cursor, nextCursor: cursor },
      hasOlder
    }
  }
}

it.each(['fails', 'is aborted'])(
  'keeps the shown window paging after a jump that %s',
  async (how) => {
    callMock.mockResolvedValueOnce(older(5, true))
    const current = mount()
    await act(async () => {
      expect(await current().open(5)).toBe(true)
    })

    const page = Promise.withResolvers<AgentSessionHistoryResult>()
    const jump = Promise.withResolvers<AgentSessionHistoryResult>()
    callMock.mockReturnValueOnce(page.promise).mockReturnValueOnce(jump.promise)
    const controller = new AbortController()
    let loading!: ReturnType<ReturnType<typeof current>['loadOlder']>
    let jumping!: Promise<boolean>
    act(() => {
      loading = current().loadOlder()
    })
    act(() => {
      jumping = current().open(2, controller.signal)
    })
    await act(async () => {
      if (how === 'is aborted') {
        controller.abort()
        jump.resolve(older(2, true))
      } else {
        jump.reject(new Error('offline'))
      }
      expect(await jumping).toBe(false)
    })
    expect(current().loadingOlder).toBe(true)
    await act(async () => {
      page.resolve(older(4, true))
      expect(await loading).toBe('applied')
    })
    expect(current().loadingOlder).toBe(false)

    callMock.mockResolvedValueOnce(older(3, false))
    await act(async () => {
      expect(await current().loadOlder()).toBe('applied')
    })
    expect(current().loadingOlder).toBe(false)
    expect(current().state?.items.map((item) => item.itemId)).toEqual(['m3', 'm4', 'm5'])
  }
)

it('drops an older page read for a window that a jump replaced', async () => {
  callMock.mockResolvedValueOnce(older(9, true))
  const current = mount()
  await act(async () => {
    await current().open(9)
  })
  const page = Promise.withResolvers<AgentSessionHistoryResult>()
  callMock.mockReturnValueOnce(page.promise).mockResolvedValueOnce(older(2, true))
  let loading!: ReturnType<ReturnType<typeof current>['loadOlder']>
  act(() => {
    loading = current().loadOlder()
  })
  await act(async () => {
    expect(await current().open(2)).toBe(true)
  })
  expect(current().loadingOlder).toBe(false)
  await act(async () => {
    page.resolve(older(8, true))
    expect(await loading).toBe('superseded')
  })
  expect(current().state?.items.map((item) => item.itemId)).toEqual(['m2'])
  expect(current().loadingOlder).toBe(false)
})

it('restores a question checkpoint without accepting a pending jump or old page', async () => {
  callMock.mockResolvedValueOnce(older(9, true))
  const current = mount()
  await act(async () => {
    expect(await current().open(9)).toBe(true)
  })
  const page = Promise.withResolvers<AgentSessionHistoryResult>()
  const jump = Promise.withResolvers<AgentSessionHistoryResult>()
  callMock.mockReturnValueOnce(page.promise).mockReturnValueOnce(jump.promise)
  let loading!: ReturnType<ReturnType<typeof current>['loadOlder']>
  let jumping!: Promise<boolean>
  act(() => {
    loading = current().loadOlder()
    jumping = current().open(2)
  })
  const saved = beginCheckpoint(current)
  await act(async () => {
    page.resolve(older(8, true))
    jump.resolve(older(2, true))
    expect(await loading).toBe('superseded')
    expect(await jumping).toBe(false)
  })
  act(() => {
    expect(saved.restore()).not.toBeNull()
  })
  expect(current().state?.items.map((item) => item.itemId)).toEqual(['m9'])
  expect(current().loadingOlder).toBe(false)
})
