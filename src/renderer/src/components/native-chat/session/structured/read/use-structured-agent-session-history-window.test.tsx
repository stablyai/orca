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
