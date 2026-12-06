import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  admitLegacyAgentStatus,
  createHookListenerState
} from '../../../../../../shared/agent-hook-listener/listener-state'
import { normalizeHookPayload } from '../../../../../../shared/agent-hook-listener/normalization/normalize-hook-payload'
import { ClaudeOwedNotificationExpiryTimers } from '../../../../../../shared/agent-hook-listener/providers/claude/background-tasks/claude-owed-notification-expiry-timers'
import { CLAUDE_OWED_TASK_NOTIFICATION_LEASE_MS } from '../../../../../../shared/agent-hook-listener/providers/claude/background-tasks/claude-owed-task-notifications'
import {
  normalizeAgentStatusPayload,
  pickParsedAgentStatusPayload
} from '../../../../../../shared/agent-status/contracts/agent-status-types'
import { hookRowTransition } from '../../../../../../shared/agent-status/lifecycle/agent-transitions'
import { AGENT_STATUS_2A_CURRENT_PRODUCER_MODE } from '../../../../../../shared/agent-status/transport/agent-status-legacy-adapter'
import type { AgentStatusIpcPayload } from '../../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { makePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import { AgentTransitionDetector } from '../../../../observations/agent-transition-detector'
import { TerminalAgentTurnNews } from '../../../../../runtime/push/notifications/terminal-agent-turn-news'
import { AgentHookServer } from '../../../agent-hook-server'
import { buildBody, PANE, postHookEvent } from '../../server.test-fixtures'

const trackMock = vi.hoisted(() => vi.fn())
vi.mock('../../../../../telemetry/client', () => ({ track: trackMock }))
vi.mock('../../../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

const SESSION_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const SESSION_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const P1 = '11111111-1111-4111-8111-111111111101'
const P2 = '22222222-2222-4222-8222-222222222202'
const P3 = '33333333-3333-4333-8333-333333333303'
const P_RESTARTED = '44444444-4444-4444-8444-444444444404'
const P_FOREIGN = '55555555-5555-4555-8555-555555555505'
const ENV = 'production'

const taskNote = (id: string) =>
  `<task-notification><task-id>${id}</task-id><status>completed</status></task-notification>`
const userPrompt = (prompt_id: string, prompt: string) => ({
  hook_event_name: 'UserPromptSubmit',
  prompt_id,
  prompt
})
const bgShell = (prompt_id: string, backgroundTaskId: string) => ({
  hook_event_name: 'PostToolUse',
  prompt_id,
  tool_name: 'Bash',
  tool_response: { backgroundTaskId }
})
const runningShell = (id: string, command = 'sleep 20') => ({
  id,
  type: 'local_bash',
  status: 'running',
  command
})
const pane = (tab: string, n: number) =>
  makePaneKey(tab, `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`)

function createListenerHarness(paneKey: string = PANE) {
  const state = createHookListenerState()
  const published: NonNullable<ReturnType<typeof normalizeHookPayload>>[] = []
  const expiry = new ClaudeOwedNotificationExpiryTimers(state)
  const deliver = (row: ReturnType<typeof normalizeHookPayload>) => {
    if (!row) {
      return null
    }
    admitLegacyAgentStatus(state, 'main-status-update', row, AGENT_STATUS_2A_CURRENT_PRODUCER_MODE)
    published.push(row)
    return row
  }
  const send = (
    hookPayload: Record<string, unknown>,
    options: { isReplay?: boolean; sessionId?: string } = {}
  ) => {
    const body = buildBody(
      { session_id: options.sessionId ?? SESSION_A, ...hookPayload },
      { paneKey, tabId: paneKey.split(':')[0] }
    )
    const row = normalizeHookPayload(state, 'claude', body, ENV, { isReplay: options.isReplay })
    if (row) {
      deliver(row)
      expiry.arm(paneKey, (restated) => {
        deliver(restated)
      })
    }
    return row
  }
  return { state, published, send, dispose: () => expiry.clearAll() }
}

describe('Claude turn-end classification invariants (STA-16018, STA-16014, STA-16013, STA-16017)', () => {
  const disposers: (() => void)[] = []

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(1_700_000_000_000)
    trackMock.mockReset()
  })

  afterEach(() => {
    for (const dispose of disposers.splice(0)) {
      dispose()
    }
    vi.useRealTimers()
  })

  it('stamps turnCompletedAt once for monitoring shells and suppresses wakeup turns except StopFailure', () => {
    const h = createListenerHarness()
    disposers.push(h.dispose)
    h.send(userPrompt(P1, 'run sleep 20'))
    h.send(bgShell(P1, 's1'))
    const stop1 = h.send({
      hook_event_name: 'Stop',
      prompt_id: P1,
      background_tasks: [runningShell('s1')]
    })
    expect(stop1?.payload.state).toBe('working')
    expect(stop1?.payload.turnCompletedAt).toBeTypeOf('number')

    vi.advanceTimersByTime(20_000)
    h.send(userPrompt(P2, taskNote('s1')))
    const stop2 = h.send({ hook_event_name: 'Stop', prompt_id: P2, background_tasks: [] })
    expect(stop2?.payload.state).toBe('done')
    expect(stop2?.payload.turnCompletedAt).toBeUndefined()
    expect(stop2?.payload.claudeUnannouncedTurnEnd).toBe(true)
    expect(hookRowTransition('working', 'done', stop2!.payload)).toBe('turn-finished')

    // Wakeup StopFailure on plain done must still announce failure instead of setting unannouncedTurnEnd.
    const hFail = createListenerHarness(pane('tab-fail', 1))
    disposers.push(hFail.dispose)
    hFail.send(userPrompt(P1, 'run sleep 20'))
    hFail.send(bgShell(P1, 's1'))
    hFail.send({ hook_event_name: 'Stop', prompt_id: P1, background_tasks: [runningShell('s1')] })
    vi.advanceTimersByTime(20_000)
    hFail.send(userPrompt(P2, taskNote('s1')))
    const failStop = hFail.send({
      hook_event_name: 'StopFailure',
      prompt_id: P2,
      error: 'rate_limit',
      background_tasks: []
    })
    expect(failStop?.payload.state).toBe('done')
    expect(failStop?.payload.claudeUnannouncedTurnEnd).toBeUndefined()
    expect(failStop?.payload.turnCompletedAt).toBeTypeOf('number')

    // Wakeup Stop beats late <task-notification>: s1 stays owed, then late wakeup settles to unannounced done.
    const hLate = createListenerHarness(pane('tab-late', 2))
    disposers.push(hLate.dispose)
    hLate.send(userPrompt(P1, 'run sleep 20'))
    hLate.send(bgShell(P1, 's1'))
    hLate.send({ hook_event_name: 'Stop', prompt_id: P1, background_tasks: [runningShell('s1')] })
    vi.advanceTimersByTime(20_000)
    const lateStop = hLate.send({ hook_event_name: 'Stop', prompt_id: P2, background_tasks: [] })
    expect(lateStop?.payload.state).toBe('working')
    expect(lateStop?.payload.turnCompletedAt).toBeUndefined()
    const lateWakeup = hLate.send(userPrompt(P2, taskNote('s1')))
    expect(lateWakeup?.payload.state).toBe('done')
    expect(lateWakeup?.payload.claudeUnannouncedTurnEnd).toBe(true)
    expect(lateWakeup?.payload.turnCompletedAt).toBeUndefined()

    // Two shells: wakeup #1 ends while shell #2 runs; wakeup #2 ends plain done -> still unannounced.
    const hTwo = createListenerHarness(pane('tab-two', 3))
    disposers.push(hTwo.dispose)
    hTwo.send(userPrompt(P1, 'run two sleeps'))
    hTwo.send(bgShell(P1, 's1'))
    hTwo.send(bgShell(P1, 's2'))
    expect(
      hTwo.send({
        hook_event_name: 'Stop',
        prompt_id: P1,
        background_tasks: [runningShell('s1', 'sleep 10'), runningShell('s2', 'sleep 30')]
      })?.payload.turnCompletedAt
    ).toBeTypeOf('number')
    vi.advanceTimersByTime(10_000)
    hTwo.send(userPrompt(P2, taskNote('s1')))
    expect(
      hTwo.send({
        hook_event_name: 'Stop',
        prompt_id: P2,
        background_tasks: [runningShell('s2', 'sleep 30')]
      })?.payload.turnCompletedAt
    ).toBeUndefined()
    vi.advanceTimersByTime(20_000)
    hTwo.send(userPrompt(P3, taskNote('s2')))
    const twoStop3 = hTwo.send({ hook_event_name: 'Stop', prompt_id: P3, background_tasks: [] })
    expect(twoStop3?.payload.claudeUnannouncedTurnEnd).toBe(true)
    expect(twoStop3?.payload.turnCompletedAt).toBeUndefined()
  })

  it('stamps turnCompletedAt on wakeup finish when Turn 1 was held unannounced by a subagent or owed shell', () => {
    const hAgent = createListenerHarness(pane('tab-agent', 4))
    disposers.push(hAgent.dispose)
    hAgent.send(userPrompt(P1, 'spawn helper'))
    hAgent.send({ hook_event_name: 'SubagentStart', agent_id: 'a1' })
    hAgent.send({
      hook_event_name: 'PostToolUse',
      prompt_id: P1,
      tool_name: 'Agent',
      tool_response: { isAsync: true, agentId: 'a1' }
    })
    expect(
      hAgent.send({
        hook_event_name: 'Stop',
        prompt_id: P1,
        background_tasks: [{ id: 'a1', type: 'local_agent', status: 'running' }]
      })?.payload.turnCompletedAt
    ).toBeUndefined()
    hAgent.send({ hook_event_name: 'SubagentStop', agent_id: 'a1' })
    vi.advanceTimersByTime(500)
    hAgent.send(userPrompt(P2, taskNote('a1')))
    const agentStop2 = hAgent.send({ hook_event_name: 'Stop', prompt_id: P2, background_tasks: [] })
    expect(agentStop2?.payload.claudeUnannouncedTurnEnd).toBeUndefined()
    expect(agentStop2?.payload.turnCompletedAt).toBeTypeOf('number')

    const hFast = createListenerHarness(pane('tab-fast', 5))
    disposers.push(hFast.dispose)
    hFast.send(userPrompt(P1, 'run sleep 1'))
    hFast.send(bgShell(P1, 's-fast'))
    expect(
      hFast.send({ hook_event_name: 'Stop', prompt_id: P1, background_tasks: [] })?.payload
        .turnCompletedAt
    ).toBeUndefined()
    vi.advanceTimersByTime(200)
    hFast.send(userPrompt(P2, taskNote('s-fast')))
    const fastStop2 = hFast.send({ hook_event_name: 'Stop', prompt_id: P2, background_tasks: [] })
    expect(fastStop2?.payload.claudeUnannouncedTurnEnd).toBeUndefined()
    expect(fastStop2?.payload.turnCompletedAt).toBeTypeOf('number')
  })

  it('promotes unclassified turn ends on lease expiry and never stamps cancelled turns (STA-16014)', () => {
    const hExpiry = createListenerHarness(pane('tab-exp', 6))
    disposers.push(hExpiry.dispose)
    const heldStop = hExpiry.send({
      hook_event_name: 'Stop',
      prompt_id: P_RESTARTED,
      background_tasks: [runningShell('s-long', 'sleep 120')]
    })
    expect(heldStop?.payload.state).toBe('working')
    expect(heldStop?.payload.turnCompletedAt).toBeUndefined()
    const beforeExpiry = hExpiry.published.length
    vi.advanceTimersByTime(CLAUDE_OWED_TASK_NOTIFICATION_LEASE_MS - 1)
    expect(hExpiry.published).toHaveLength(beforeExpiry)
    vi.advanceTimersByTime(1)
    expect(hExpiry.published).toHaveLength(beforeExpiry + 1)
    expect(hExpiry.published.at(-1)?.payload.turnCompletedAt).toBeTypeOf('number')

    const hPlain = createListenerHarness(pane('tab-plain', 7))
    disposers.push(hPlain.dispose)
    hPlain.send(userPrompt(P1, 'start cron'))
    hPlain.send({ hook_event_name: 'Stop', prompt_id: P1, session_crons: [{ id: 'c1' }] })
    vi.advanceTimersByTime(5_000)
    const plainStop = hPlain.send({ hook_event_name: 'Stop', prompt_id: P2, session_crons: [] })
    expect(plainStop?.payload.claudeUnannouncedTurnEnd).toBe(true)
    expect(plainStop?.payload.turnCompletedAt).toBeUndefined()
    vi.advanceTimersByTime(CLAUDE_OWED_TASK_NOTIFICATION_LEASE_MS)
    const promoted = hPlain.published.at(-1)?.payload
    expect(promoted?.claudeUnannouncedTurnEnd).toBeUndefined()
    expect(promoted?.turnCompletedAt).toBeTypeOf('number')

    const hCancel = createListenerHarness(pane('tab-cancel', 8))
    disposers.push(hCancel.dispose)
    hCancel.send(userPrompt(P1, 'work'))
    const cancelStop = hCancel.send({ hook_event_name: 'Stop', prompt_id: P1, is_interrupt: true })
    expect(cancelStop?.payload.claudeUnannouncedTurnEnd).toBe(true)
    expect(cancelStop?.payload.turnCompletedAt).toBeUndefined()
  })

  it('keeps pane idle on unknown-session prompt replay (STA-16017) and round-trips wire marker', () => {
    const paneKey = pane('tab-replay', 9)
    const h = createListenerHarness(paneKey)
    disposers.push(h.dispose)
    h.send(userPrompt(P1, 'hello'))
    h.send({ hook_event_name: 'Stop', prompt_id: P1 })
    expect(
      h.send(userPrompt(P_FOREIGN, 'old session'), { isReplay: true, sessionId: SESSION_B })
    ).toBeNull()
    expect(h.state.lastStatusByPaneKey.get(paneKey)?.payload.state).toBe('done')

    const donePayload = normalizeAgentStatusPayload({
      state: 'done',
      prompt: '',
      agentType: 'claude',
      claudeUnannouncedTurnEnd: true
    })
    expect(donePayload?.claudeUnannouncedTurnEnd).toBe(true)
    expect(pickParsedAgentStatusPayload(donePayload!).claudeUnannouncedTurnEnd).toBe(true)
    expect(
      normalizeAgentStatusPayload({
        state: 'working',
        prompt: '',
        agentType: 'claude',
        claudeUnannouncedTurnEnd: true
      })?.claudeUnannouncedTurnEnd
    ).toBeUndefined()
  })

  it('counts mid-turn and late-renamed user prompts in telemetry without counting wakeups (STA-16013)', async () => {
    vi.useRealTimers()
    const root = mkdtempSync(join(tmpdir(), 'orca-claude-prompt-telemetry-'))
    const server = new AgentHookServer()
    disposers.push(() => {
      server.stop()
      rmSync(root, { recursive: true, force: true })
    })
    await server.start({ env: ENV, userDataPath: join(root, 'orca') })

    const post = async (hookPayload: Record<string, unknown>) => {
      const res = await postHookEvent(server, buildBody({ session_id: SESSION_A, ...hookPayload }))
      expect(res.status).toBe(204)
    }
    const count = () => trackMock.mock.calls.filter(([name]) => name === 'agent_prompt_sent').length

    await post(userPrompt(P1, 'run sleep 20'))
    expect(count()).toBe(1)
    await post(bgShell(P1, 's1'))
    await post(userPrompt(P1, 'also check tests'))
    expect(count()).toBe(2)
    await post(userPrompt(P1, 'also check tests'))
    expect(count()).toBe(2)
    await post({ hook_event_name: 'Stop', prompt_id: P1, background_tasks: [runningShell('s1')] })

    await post({ hook_event_name: 'PreToolUse', prompt_id: P2, tool_name: 'Read' })
    await post(userPrompt(P2, taskNote('s1')))
    expect(count()).toBe(2)

    await post({ hook_event_name: 'Stop', prompt_id: P2, background_tasks: [] })
    await post({ hook_event_name: 'PreToolUse', prompt_id: P3, tool_name: 'Read' })
    await post(userPrompt(P3, 'third prompt'))
    expect(count()).toBe(3)
  })

  it('routes claudeUnannouncedTurnEnd and promoted done rows cleanly for phone push vs allClearOnly workers', () => {
    const paneKey = pane('tab-news', 10)
    let currentRow: AgentStatusIpcPayload | null = null
    let listener:
      | ((m: { before: AgentStatusIpcPayload | null; after: AgentStatusIpcPayload | null }) => void)
      | null = null
    const detector = new AgentTransitionDetector({
      resolveTabWorktreeId: () => 'wt-1',
      subscribeToPtyExit: () => () => {},
      now: () => Date.now()
    })
    disposers.push(
      detector.attach({
        getStatusSnapshot: () => (currentRow ? [currentRow] : []),
        getStatusSnapshotForPane: (key) => (currentRow && key === paneKey ? [currentRow] : []),
        subscribeStatusRowMutations: (fn) => {
          listener = fn
          return () => {
            listener = null
          }
        }
      })
    )
    const setTimer = (run: () => void, delayMs: number) => {
      const id = setTimeout(run, delayMs)
      return { cancel: () => clearTimeout(id) }
    }
    const phoneDeliveries: (number | undefined)[] = []
    const workerDeliveries: number[] = []
    const phoneNews = new TerminalAgentTurnNews({
      readHookRow: (key) => (key === paneKey ? currentRow : null),
      prepare: (item) => item,
      deliver: (_item, row) => phoneDeliveries.push(row.turnCompletedAt),
      setTimer
    })
    const workerNews = new TerminalAgentTurnNews({
      readHookRow: (key) => (key === paneKey ? currentRow : null),
      prepare: (item) => item,
      deliver: (_item, row) => workerDeliveries.push(row.stateStartedAt),
      setTimer,
      allClearOnly: true
    })
    disposers.push(
      detector.subscribe((c) => phoneNews.observe(c)),
      detector.subscribe((c) => workerNews.observe(c)),
      () => phoneNews.dispose(),
      () => workerNews.dispose()
    )
    const emit = (patch: Partial<AgentStatusIpcPayload> & Pick<AgentStatusIpcPayload, 'state'>) => {
      const before = currentRow
      currentRow = {
        paneKey,
        connectionId: null,
        receivedAt: Date.now(),
        stateStartedAt: Date.now(),
        prompt: 'work',
        agentType: 'claude',
        worktreeId: 'wt-1',
        ...patch
      }
      listener?.({ before, after: currentRow })
    }

    emit({ state: 'working', stateStartedAt: 1_000 })
    emit({
      state: 'working',
      workingMode: 'monitoring',
      stateStartedAt: 1_000,
      turnCompletedAt: 2_000
    })
    expect(phoneDeliveries).toEqual([2_000])
    expect(workerDeliveries).toEqual([])

    vi.advanceTimersByTime(5_000)
    emit({ state: 'done', stateStartedAt: 7_000, claudeUnannouncedTurnEnd: true })
    vi.advanceTimersByTime(2_000)
    expect(phoneDeliveries).toEqual([2_000])
    expect(workerDeliveries).toEqual([7_000])

    emit({ state: 'working', stateStartedAt: 10_000 })
    emit({ state: 'done', stateStartedAt: 11_000, claudeUnannouncedTurnEnd: true })
    vi.advanceTimersByTime(2_000)
    expect(phoneDeliveries).toEqual([2_000])
    emit({ state: 'done', stateStartedAt: 11_000, turnCompletedAt: 11_000 })
    vi.advanceTimersByTime(2_000)
    expect(phoneDeliveries).toEqual([2_000, 11_000])
  })

  it('drops expiry timers immediately on pane clear with zero later callbacks', () => {
    const state = createHookListenerState()
    const expiry = new ClaudeOwedNotificationExpiryTimers(state)
    disposers.push(() => expiry.clearAll())
    const fired: string[] = []
    for (let i = 0; i < 100; i++) {
      const paneKey = pane(`tab-clear-${i}`, 100 + i)
      const body = buildBody(
        {
          session_id: SESSION_A,
          hook_event_name: 'Stop',
          prompt_id: P_RESTARTED,
          background_tasks: [runningShell(`s-${i}`)]
        },
        { paneKey, tabId: `tab-clear-${i}` }
      )
      const row = normalizeHookPayload(state, 'claude', body, ENV)
      admitLegacyAgentStatus(
        state,
        'main-status-update',
        row!,
        AGENT_STATUS_2A_CURRENT_PRODUCER_MODE
      )
      expiry.arm(paneKey, () => fired.push(paneKey))
      expiry.clear(paneKey)
    }
    vi.advanceTimersByTime(CLAUDE_OWED_TASK_NOTIFICATION_LEASE_MS + 1_000)
    expect(fired).toEqual([])
  })
})
