import { afterEach, expect, it, vi } from 'vitest'
import { DEFAULT_MAX_IDLE_NATIVE_CHAT_CHILDREN } from '../../../../shared/native-chat/settings/native-chat-idle-stop'
import { StructuredAgentSessionConversations } from '../host/structured-agent-session-conversations'
import { createStructuredAgentSessionLogger } from '../host/structured-agent-session-logger'
import type { StructuredAgentSessionHostDeps } from '../host/structured-agent-session-host-types'
import { HOST_TEST_NOW } from '../host/testing/structured-agent-session-host-test-data.test-fixture'
import { StructuredAgentSessionIdleSweep } from './structured-agent-session-idle-sweep'

let sweep: StructuredAgentSessionIdleSweep | undefined

afterEach(() => {
  sweep?.dispose()
  sweep = undefined
  vi.useRealTimers()
})

it('evicts burst idle children down to DEFAULT_MAX_IDLE_NATIVE_CHAT_CHILDREN with zero timer leaks and skips viewed work reads', async () => {
  vi.useFakeTimers()
  let now = HOST_TEST_NOW
  const workReads = vi.fn(async () => ({ activeTurn: false, actionablePrompt: false }))
  const stopped: string[] = []
  const viewedIds = new Set<string>(['viewed-0', 'viewed-1'])
  const sessions = new StructuredAgentSessionConversations({
    deliver: () => {},
    logger: createStructuredAgentSessionLogger(),
    now: () => now
  })
  const makeSession = (id: string) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: idle sweep test double implements only journal reads/observers and child.
    ({
      journal: {
        observeCommits: () => () => {},
        epochReplacements: { observe: () => () => {} },
        stopMarks: { observeSettleEdges: () => () => {} },
        cursor: () => ({ epoch: 'e', sequence: 0 }),
        readWork: workReads,
        reads: {
          input: async () => ({ submissions: [] }),
          pendingSubmissions: async () => []
        },
        close: async () => {}
      },
      params: {},
      child: { generation: `gen-${id}`, fence: 1, phase: 'ready' }
    }) as unknown as Parameters<typeof sessions.set>[1]

  sweep = new StructuredAgentSessionIdleSweep({
    sessions,
    serialize: (_id, task) => task(),
    now: () => now,
    isDisposed: () => false,
    deliveryActive: () => false,
    childWorkOpen: () => false,
    hasOpenDispatch: () => false,
    providerHoldsDispatch: () => false,
    confirmIdle: () => undefined,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: store stub provides only idle-sweep read methods.
    store: {
      getConversation: () => null,
      replacedRuntime: () => false
    } as unknown as StructuredAgentSessionHostDeps['store'] & {
      replacedRuntime: (id: string) => boolean
    },
    stopAgent: async (id) => {
      stopped.push(id)
      const s = sessions.get(id)
      if (s) {
        s.child = null
      }
    },
    stopStartingAgent: async () => {},
    startTimed: () => false,
    closeConversation: async (id) => sessions.delete(id),
    logger: createStructuredAgentSessionLogger(),
    viewed: (id) => viewedIds.has(id)
  })
  sweep.start()
  expect(vi.getTimerCount()).toBe(1)

  for (const id of viewedIds) {
    now += 100
    sessions.set(id, makeSession(id))
  }
  const totalIdle = 40
  for (let i = 0; i < totalIdle; i += 1) {
    now += 100
    sessions.set(`idle-${i}`, makeSession(`idle-${i}`))
  }

  workReads.mockClear()
  await sweep.tick()

  expect(stopped).toHaveLength(totalIdle - DEFAULT_MAX_IDLE_NATIVE_CHAT_CHILDREN)
  expect(stopped[0]).toBe('idle-0')
  expect(stopped.at(-1)).toBe(`idle-${totalIdle - DEFAULT_MAX_IDLE_NATIVE_CHAT_CHILDREN - 1}`)
  expect(sessions.loadedSessionIds()).toHaveLength(
    DEFAULT_MAX_IDLE_NATIVE_CHAT_CHILDREN + viewedIds.size
  )
  for (const id of viewedIds) {
    expect(sessions.get(id)?.child).not.toBeNull()
  }

  sweep.dispose()
  expect(vi.getTimerCount()).toBe(0)
})
