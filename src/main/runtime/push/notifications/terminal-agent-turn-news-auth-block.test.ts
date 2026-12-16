import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentHookServer } from '../../../agent-hooks/server/agent-hook-server'
import { AgentTransitionDetector } from '../../../agent-hooks/observations/agent-transition-detector'
import { AGENT_AUTH_BLOCK_QUIET_MS } from '../../../../shared/agent-status/lifecycle/agent-transitions'
import { createTerminalAgentStatusProcessor } from '../../../../shared/program-status/terminal-agent-status-processor'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { TerminalAgentTurnNews } from './terminal-agent-turn-news'

vi.mock('../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

const TAB_ID = 'tab-agy'
const PANE_KEY = `${TAB_ID}:11111111-1111-4111-8111-111111111111`
const WORKTREE_ID = 'repo::/tmp/wt'
const cleanups: (() => void)[] = []

function createHarness() {
  const server = new AgentHookServer()
  const detector = new AgentTransitionDetector({
    resolveTabWorktreeId: (tabId) => (tabId === TAB_ID ? WORKTREE_ID : undefined),
    subscribeToPtyExit: () => () => {},
    now: () => Date.now()
  })
  const delivered: AgentStatusIpcPayload[] = []
  const news = new TerminalAgentTurnNews({
    readHookRow: (k) => detector.latestRow(k),
    prepare: (item) => item,
    deliver: (_prepared, row) => delivered.push(row),
    setTimer: (run, ms) => {
      const id = setTimeout(run, ms)
      return { cancel: () => clearTimeout(id) }
    }
  })
  const detachNews = detector.subscribe((c) => news.observe(c))
  const detachDetector = detector.attach(server)
  const processOsc = createTerminalAgentStatusProcessor()
  cleanups.push(() => {
    news.dispose()
    detachNews()
    detachDetector()
    server.stop()
  })
  const osc = (fields: string, msg?: string): void => {
    const chunk = processOsc(
      `\x1b]7501;${fields}:app=antigravity${msg ? `:msg=${Buffer.from(msg).toString('base64')}` : ''}\x07`
    )
    if (chunk.programStatusFacet !== undefined) {
      server.ingestProgramStatusFacet({ paneKey: PANE_KEY, facet: chunk.programStatusFacet })
    }
    for (const payload of chunk.payloads) {
      server.ingestTerminalStatus({
        paneKey: PANE_KEY,
        tabId: TAB_ID,
        worktreeId: WORKTREE_ID,
        payload,
        fromProgramStatus: chunk.programStatusPayloads?.has(payload) || undefined,
        removesProgramStatusRow: chunk.programStatusRowRemovals?.has(payload) || undefined
      })
    }
  }
  return { delivered, news, osc }
}

describe('TerminalAgentTurnNews transient OSC 7501 auth blocks', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(1_700_000_000_000)
  })
  afterEach(() => {
    cleanups.splice(0).forEach((fn) => fn())
    vi.useRealTimers()
  })

  it.each(['idle', 'working', 'clear'])(
    'suppresses transient blocked:auth cleared by %s',
    (clearState) => {
      const h = createHarness()
      h.osc('state=blocked:kind=auth', 'Sign in required')
      expect(h.delivered).toHaveLength(0)
      expect(h.news.hasPending(PANE_KEY)).toBe(false)
      vi.advanceTimersByTime(100)
      h.osc(`state=${clearState}`)
      vi.advanceTimersByTime(AGENT_AUTH_BLOCK_QUIET_MS + 1_000)
      expect(h.delivered).toHaveLength(0)
    }
  )

  it('delivers once after quiet window, flushes on escalation, and keeps non-auth prompts immediate', () => {
    const persisted = createHarness()
    persisted.osc('state=blocked:kind=auth', 'Sign in required')
    vi.advanceTimersByTime(AGENT_AUTH_BLOCK_QUIET_MS - 1)
    expect(persisted.delivered).toHaveLength(0)
    vi.advanceTimersByTime(1)
    expect(persisted.delivered).toMatchObject([
      { state: 'blocked', agentType: 'antigravity', toolInput: 'Sign in required' }
    ])

    const escalated = createHarness()
    escalated.osc('state=blocked:kind=auth', 'Sign in required')
    vi.advanceTimersByTime(100)
    escalated.osc('state=blocked:kind=permission', 'Allow bash?')
    expect(escalated.delivered).toMatchObject([{ state: 'waiting', toolInput: 'Allow bash?' }])
    vi.advanceTimersByTime(AGENT_AUTH_BLOCK_QUIET_MS + 500)
    expect(escalated.delivered).toHaveLength(1)

    const unnamed = createHarness()
    unnamed.osc('state=blocked:kind=auth', 'Sign in required')
    vi.advanceTimersByTime(100)
    unnamed.osc('state=blocked', 'Sign in required')
    vi.advanceTimersByTime(300)
    expect(unnamed.delivered).toMatchObject([{ state: 'blocked', toolInput: 'Sign in required' }])

    const nonAuth = createHarness()
    nonAuth.osc('state=blocked:kind=question', 'Choose environment')
    expect(nonAuth.delivered).toMatchObject([{ state: 'waiting', toolInput: 'Choose environment' }])
  })

  it('keeps re-armed auth timers tracked so subsequent working or dispose cancels cleanly', () => {
    const h = createHarness()
    let current: AgentStatusIpcPayload = {
      paneKey: PANE_KEY,
      worktreeId: WORKTREE_ID,
      connectionId: null,
      state: 'blocked',
      prompt: '',
      agentType: 'antigravity',
      toolInput: 'Sign in required',
      receivedAt: 1_000,
      stateStartedAt: 1_000,
      programStatus: {
        state: 'blocked',
        kind: 'auth',
        message: 'Sign in required',
        observedAt: 1_000
      }
    }
    const delivered: AgentStatusIpcPayload[] = []
    const news = new TerminalAgentTurnNews({
      readHookRow: (k) => (k === PANE_KEY ? current : null),
      prepare: (item) => item,
      deliver: (_prepared, row) => delivered.push(row),
      setTimer: (run, ms) => {
        const id = setTimeout(run, ms)
        return { cancel: () => clearTimeout(id) }
      }
    })
    cleanups.push(() => news.dispose())
    const workspace = { worktreeId: WORKTREE_ID, sshHostId: null }
    news.observe({
      kind: 'moved',
      paneKey: PANE_KEY,
      workspace,
      from: 'rest',
      to: 'needs-you',
      at: 1_000,
      transition: 'needs-input'
    })
    vi.advanceTimersByTime(AGENT_AUTH_BLOCK_QUIET_MS - 100)
    // A new stateStartedAt while staying in needs-you re-arms the timer without orphaning it.
    current = { ...current, stateStartedAt: 3_900, receivedAt: 3_900 }
    news.observe({ kind: 'observed', paneKey: PANE_KEY, workspace, phase: 'needs-you', at: 3_900 })
    vi.advanceTimersByTime(200)
    expect(delivered).toHaveLength(0)

    news.observe({
      kind: 'moved',
      paneKey: PANE_KEY,
      workspace,
      from: 'needs-you',
      to: 'working',
      at: 4_100,
      transition: null
    })
    expect(vi.getTimerCount()).toBe(0)
    vi.advanceTimersByTime(AGENT_AUTH_BLOCK_QUIET_MS + 500)
    expect(delivered).toHaveLength(0)
    expect(h.delivered).toHaveLength(0)
  })
})
