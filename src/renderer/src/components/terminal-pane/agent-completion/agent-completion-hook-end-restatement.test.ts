// One host turn end is one banner, however the host restates it: a restatement that drops the
// agent shares the end's identity, and one that adds the reply and verdict refreshes the pending
// banner while keeping the agent. The pane's row is replaced by each status, as a mirror does.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAgentCompletionCoordinator } from './agent-completion-coordinator'
import type {
  AgentCompletionDispatchMeta,
  AgentCompletionStatusSnapshot
} from './agent-completion-coordinator-types'

// The notifier remembers announced ends per pane, so each case uses its own pane.
let paneSeq = 0
const START = 1_700_000_000_000
const DONE_AT = START + 10_000
const cleanups: (() => void)[] = []

function createHarness() {
  let current: AgentCompletionStatusSnapshot | undefined
  const banners: { title: string; status?: AgentCompletionStatusSnapshot }[] = []
  const coordinator = createAgentCompletionCoordinator({
    paneKey: `tab-wsl-${++paneSeq}:11111111-1111-4111-8111-111111111111`,
    statusLane: 'hook',
    getPtyId: () => 'pty-1',
    usesHookTurnEnds: () => true,
    inspectProcess: async () => ({ foregroundProcess: null, hasChildProcesses: false }),
    dispatchCompletion: (title, meta?: AgentCompletionDispatchMeta) =>
      banners.push({ title, status: meta?.agentStatus }),
    readCurrentAgentStatus: () => current,
    subscribeCurrentAgentStatus: () => () => {},
    isLive: () => true
  })
  cleanups.push(() => coordinator.dispose())
  const observe = (next: AgentCompletionStatusSnapshot): void => {
    current = next
    coordinator.observeHookStatus(next)
  }
  observe({ state: 'working', prompt: 'fix it', agentType: 'claude', stateStartedAt: START })
  return { banners, observe }
}

const done = (
  overrides: Partial<AgentCompletionStatusSnapshot> = {}
): AgentCompletionStatusSnapshot => ({
  state: 'done',
  prompt: 'fix it',
  agentType: 'claude',
  stateStartedAt: DONE_AT,
  turnEndedAt: DONE_AT,
  ...overrides
})

const agentless = (
  overrides: Partial<AgentCompletionStatusSnapshot> = {}
): AgentCompletionStatusSnapshot => {
  const { agentType: _agent, ...rest } = done(overrides)
  return rest
}

describe('hook turn end restatements', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(DONE_AT)
  })
  afterEach(() => {
    cleanups.splice(0).forEach((fn) => fn())
    vi.useRealTimers()
  })

  it.each([
    ['inside the quiet window', 100],
    ['after the quiet window', 2_000],
    ["past main's cooldown", 7_000]
  ])('a restatement without the agent %s is the same banner, titled claude', (_when, gap) => {
    const h = createHarness()
    h.observe(done())
    vi.advanceTimersByTime(gap)
    h.observe(agentless({ lastAssistantMessage: 'Fixed.' }))
    vi.advanceTimersByTime(10_000)
    expect(h.banners.map(({ title }) => title)).toEqual(['claude'])
    expect(h.banners[0]!.status).toMatchObject({ agentType: 'claude', turnEndedAt: DONE_AT })
  })

  it('a restatement adding the reply and a failed verdict refreshes the pending banner', () => {
    const h = createHarness()
    h.observe(done())
    vi.advanceTimersByTime(100)
    const mainAgent = {
      state: 'done' as const,
      outcome: 'failure' as const,
      stateStartedAt: DONE_AT
    }
    h.observe(agentless({ lastAssistantMessage: 'The build failed.', mainAgent }))
    vi.advanceTimersByTime(10_000)
    expect(h.banners).toHaveLength(1)
    expect(h.banners[0]).toMatchObject({
      title: 'claude',
      status: { agentType: 'claude', lastAssistantMessage: 'The build failed.', mainAgent }
    })
  })

  it('an agentless end followed by its restatement naming claude is titled claude', () => {
    const h = createHarness()
    h.observe(agentless())
    vi.advanceTimersByTime(100)
    h.observe(done({ lastAssistantMessage: 'Fixed.' }))
    vi.advanceTimersByTime(10_000)
    expect(h.banners).toHaveLength(1)
    expect(h.banners[0]).toMatchObject({
      title: 'claude',
      status: { agentType: 'claude', lastAssistantMessage: 'Fixed.' }
    })
  })

  it('a re-entered Stop with a new host turn end still alerts, keeping the agent', () => {
    const h = createHarness()
    h.observe(done({ lastAssistantMessage: 'First answer.' }))
    vi.advanceTimersByTime(2_000)
    h.observe(agentless({ turnEndedAt: DONE_AT + 3_000, lastAssistantMessage: 'Second answer.' }))
    vi.advanceTimersByTime(10_000)
    expect(h.banners.map(({ title }) => title)).toEqual(['claude', 'claude'])
    expect(h.banners[1]!.status).toMatchObject({
      agentType: 'claude',
      turnEndedAt: DONE_AT + 3_000,
      lastAssistantMessage: 'Second answer.'
    })
  })

  it('stamp-less ends on a pinned state clock never mix their content', () => {
    const h = createHarness()
    h.observe(done({ turnEndedAt: undefined, lastAssistantMessage: 'First answer.' }))
    vi.advanceTimersByTime(100)
    h.observe(agentless({ turnEndedAt: undefined }))
    vi.advanceTimersByTime(10_000)
    expect(h.banners).toHaveLength(1)
    expect(h.banners[0]!.status).not.toHaveProperty('lastAssistantMessage')
  })
})
