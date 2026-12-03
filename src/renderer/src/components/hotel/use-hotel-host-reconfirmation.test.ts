// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { HotelSourceSession } from './model/hotel-residents'
import { useHotelHostReconfirmation } from './use-hotel-host-reconfirmation'

const HOST = toRuntimeExecutionHostId('env-1')
const rpc = vi.hoisted(() => {
  const asked: string[] = []
  return { asked }
})
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (_target: unknown, method: string, params: { terminal?: string }) => {
    if (method === 'terminal.list') {
      return {
        truncated: false,
        hostScope: { hostIds: ['local'], omittedHostIds: [] },
        terminals: ['a', 'b'].map((pane) => ({
          tabId: `tab-${pane}`,
          leafId: `leaf-${pane}`,
          connected: true,
          ptyId: `pty-${pane}`,
          exitCause: null,
          handle: `term-${pane}`
        }))
      }
    }
    rpc.asked.push(params.terminal ?? '')
    // Pane b's host cannot answer for it; pane a's answers.
    if (params.terminal === 'term-b') {
      throw new Error('timeout')
    }
    return { agentStatus: { isRunningAgent: true, status: 'working' } }
  }
}))

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  vi.setSystemTime(10_000)
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

function source(pane: 'a' | 'b'): HotelSourceSession {
  return {
    paneKey: `tab-${pane}:leaf-${pane}`,
    hostId: HOST,
    hostAvailable: true,
    projectId: 'repo-1',
    projectName: 'orca',
    worktreeId: 'wt-1',
    worktreeName: 'main',
    workspaceKind: 'worktree',
    tabId: `tab-${pane}`,
    leafId: `leaf-${pane}`,
    agentType: 'claude',
    rowState: 'working',
    task: '',
    // Evidence from before contact began again, so the host must be asked.
    entry: {
      state: 'working',
      prompt: '',
      updatedAt: 1,
      stateStartedAt: 1,
      paneKey: `tab-${pane}:leaf-${pane}`,
      stateHistory: []
    },
    chatSessionId: null,
    hasLivePty: true,
    subagents: []
  }
}

it('asks nothing while hidden, keeps one pane’s answer when another fails, and re-asks only the failed pane', async () => {
  const sources = [source('a'), source('b')]
  const contactIds = new Map([[HOST, 'run-1|1|1']])
  const hook = renderHook(
    (props: { active: boolean }) =>
      useHotelHostReconfirmation(sources, contactIds, 10_000, props.active),
    { initialProps: { active: false } }
  )
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5_000)
  })
  expect(rpc.asked).toEqual([])

  hook.rerender({ active: true })
  await act(async () => {})
  // Pane a's verdict narrows what is pending to pane b, which is asked again at once; never pane a.
  expect(rpc.asked).toEqual(['term-a', 'term-b', 'term-b'])
  // Pane a's vouched state stands; pane b's claim is not confirmed by an unanswered question.
  const byPane = new Map(hook.result.current.map((entry) => [entry.paneKey, entry]))
  expect(byPane.get('tab-a:leaf-a')?.reconfirming).toBeUndefined()
  expect(byPane.get('tab-b:leaf-b')?.reconfirming).toBe(true)

  // After a pause the retry asks again only about the pane still unanswered.
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2_000)
  })
  expect(rpc.asked).toEqual(['term-a', 'term-b', 'term-b', 'term-b'])

  // Hidden again: retries stop.
  hook.rerender({ active: false })
  await act(async () => {
    await vi.advanceTimersByTimeAsync(10_000)
  })
  expect(rpc.asked).toEqual(['term-a', 'term-b', 'term-b', 'term-b'])
})
