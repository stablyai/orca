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

const taskNotification = (taskId: string) =>
  `<task-notification><task-id>${taskId}</task-id><status>completed</status></task-notification>`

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

  return {
    state,
    published,
    send,
    dispose: () => expiry.clearAll()
  }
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

  it('stamps turnCompletedAt once for a monitoring shell and suppresses its wakeup turn (normal, late prompt, and multi-shell)', () => {
    const h = createListenerHarness()
    disposers.push(h.dispose)

    h.send({ hook_event_name: 'UserPromptSubmit', prompt_id: P1, prompt: 'run sleep 20' })
    h.send({
      hook_event_name: 'PostToolUse',
      prompt_id: P1,
      tool_name: 'Bash',
      tool_response: { backgroundTaskId: 's1' }
    })
    const stop1 = h.send({
      hook_event_name: 'Stop',
      prompt_id: P1,
      background_tasks: [{ id: 's1', type: 'local_bash', status: 'running', command: 'sleep 20' }]
    })
    expect(stop1?.payload.state).toBe('working')
    expect(stop1?.payload.turnCompletedAt).toBeTypeOf('number')

    vi.advanceTimersByTime(20_000)
    h.send({ hook_event_name: 'UserPromptSubmit', prompt_id: P2, prompt: taskNotification('s1') })
    const stop2 = h.send({ hook_event_name: 'Stop', prompt_id: P2, background_tasks: [] })
    expect(stop2?.payload.state).toBe('done')
    expect(stop2?.payload.turnCompletedAt).toBeUndefined()
    expect(stop2?.payload.claudeUnannouncedTurnEnd).toBe(true)
    expect(hookRowTransition('working', 'done', stop2!.payload)).toBe('turn-finished')

    // Wakeup StopFailure on plain done must still announce failure instead of setting unannouncedTurnEnd.
    const hFail = createListenerHarness(
      makePaneKey('tab-fail', '12121212-1212-4121-8121-121212121212')
    )
    disposers.push(hFail.dispose)
    hFail.send({ hook_event_name: 'UserPromptSubmit', prompt_id: P1, prompt: 'run sleep 20' })
    hFail.send({
      hook_event_name: 'PostToolUse',
      prompt_id: P1,
      tool_name: 'Bash',
      tool_response: { backgroundTaskId: 's1' }
    })
    hFail.send({
      hook_event_name: 'Stop',
      prompt_id: P1,
      background_tasks: [{ id: 's1', type: 'local_bash', status: 'running', command: 'sleep 20' }]
    })
    vi.advanceTimersByTime(20_000)
    hFail.send({
      hook_event_name: 'UserPromptSubmit',
      prompt_id: P2,
      prompt: taskNotification('s1')
    })
    const failStop = hFail.send({
      hook_event_name: 'StopFailure',
      prompt_id: P2,
      error: 'rate_limit',
      background_tasks: []
    })
    expect(failStop?.payload.state).toBe('done')
    expect(failStop?.payload.claudeUnannouncedTurnEnd).toBeUndefined()
    expect(failStop?.payload.turnCompletedAt).toBeTypeOf('number')

    // Wakeup Stop beats its late <task-notification>: s1 stays owed (working), then late wakeup settles to unannounced done.
    const hLate = createListenerHarness(
      makePaneKey('tab-2', '22222222-2222-4222-8222-222222222222')
    )
    disposers.push(hLate.dispose)
    hLate.send({ hook_event_name: 'UserPromptSubmit', prompt_id: P1, prompt: 'run sleep 20' })
    hLate.send({
      hook_event_name: 'PostToolUse',
      prompt_id: P1,
      tool_name: 'Bash',
      tool_response: { backgroundTaskId: 's1' }
    })
    hLate.send({
      hook_event_name: 'Stop',
      prompt_id: P1,
      background_tasks: [{ id: 's1', type: 'local_bash', status: 'running', command: 'sleep 20' }]
    })
    vi.advanceTimersByTime(20_000)
    const lateStop = hLate.send({ hook_event_name: 'Stop', prompt_id: P2, background_tasks: [] })
    expect(lateStop?.payload.state).toBe('working')
    expect(lateStop?.payload.turnCompletedAt).toBeUndefined()
    const lateWakeupPrompt = hLate.send({
      hook_event_name: 'UserPromptSubmit',
      prompt_id: P2,
      prompt: taskNotification('s1')
    })
    expect(lateWakeupPrompt?.payload.state).toBe('done')
    expect(lateWakeupPrompt?.payload.claudeUnannouncedTurnEnd).toBe(true)
    expect(lateWakeupPrompt?.payload.turnCompletedAt).toBeUndefined()

    // Two shells: wakeup #1 ends while shell #2 still runs; wakeup #2 ends plain done -> still unannounced.
    const hTwo = createListenerHarness(makePaneKey('tab-3', '33333333-3333-4333-8333-333333333333'))
    disposers.push(hTwo.dispose)
    hTwo.send({ hook_event_name: 'UserPromptSubmit', prompt_id: P1, prompt: 'run two sleeps' })
    hTwo.send({
      hook_event_name: 'PostToolUse',
      prompt_id: P1,
      tool_name: 'Bash',
      tool_response: { backgroundTaskId: 's1' }
    })
    hTwo.send({
      hook_event_name: 'PostToolUse',
      prompt_id: P1,
      tool_name: 'Bash',
      tool_response: { backgroundTaskId: 's2' }
    })
    const twoStop1 = hTwo.send({
      hook_event_name: 'Stop',
      prompt_id: P1,
      background_tasks: [
        { id: 's1', type: 'local_bash', status: 'running', command: 'sleep 10' },
        { id: 's2', type: 'local_bash', status: 'running', command: 'sleep 30' }
      ]
    })
    expect(twoStop1?.payload.turnCompletedAt).toBeTypeOf('number')
    vi.advanceTimersByTime(10_000)
    hTwo.send({
      hook_event_name: 'UserPromptSubmit',
      prompt_id: P2,
      prompt: taskNotification('s1')
    })
    const twoStop2 = hTwo.send({
      hook_event_name: 'Stop',
      prompt_id: P2,
      background_tasks: [{ id: 's2', type: 'local_bash', status: 'running', command: 'sleep 30' }]
    })
    expect(twoStop2?.payload.turnCompletedAt).toBeUndefined()
    vi.advanceTimersByTime(20_000)
    hTwo.send({
      hook_event_name: 'UserPromptSubmit',
      prompt_id: P3,
      prompt: taskNotification('s2')
    })
    const twoStop3 = hTwo.send({ hook_event_name: 'Stop', prompt_id: P3, background_tasks: [] })
    expect(twoStop3?.payload.claudeUnannouncedTurnEnd).toBe(true)
    expect(twoStop3?.payload.turnCompletedAt).toBeUndefined()
  })

  it('stamps turnCompletedAt on wakeup finish when Turn 1 was held unannounced by a subagent or already-owed shell', () => {
    const hAgent = createListenerHarness(
      makePaneKey('tab-4', '44444444-4444-4444-8444-444444444444')
    )
    disposers.push(hAgent.dispose)
    hAgent.send({ hook_event_name: 'UserPromptSubmit', prompt_id: P1, prompt: 'spawn helper' })
    hAgent.send({ hook_event_name: 'SubagentStart', agent_id: 'a1' })
    hAgent.send({
      hook_event_name: 'PostToolUse',
      prompt_id: P1,
      tool_name: 'Agent',
      tool_response: { isAsync: true, agentId: 'a1' }
    })
    const agentStop1 = hAgent.send({
      hook_event_name: 'Stop',
      prompt_id: P1,
      background_tasks: [{ id: 'a1', type: 'local_agent', status: 'running' }]
    })
    expect(agentStop1?.payload.turnCompletedAt).toBeUndefined()

    hAgent.send({ hook_event_name: 'SubagentStop', agent_id: 'a1' })
    vi.advanceTimersByTime(500)
    hAgent.send({
      hook_event_name: 'UserPromptSubmit',
      prompt_id: P2,
      prompt: taskNotification('a1')
    })
    const agentStop2 = hAgent.send({ hook_event_name: 'Stop', prompt_id: P2, background_tasks: [] })
    expect(agentStop2?.payload.claudeUnannouncedTurnEnd).toBeUndefined()
    expect(agentStop2?.payload.turnCompletedAt).toBeTypeOf('number')

    const hFast = createListenerHarness(
      makePaneKey('tab-5', '55555555-5555-4555-8555-555555555555')
    )
    disposers.push(hFast.dispose)
    hFast.send({ hook_event_name: 'UserPromptSubmit', prompt_id: P1, prompt: 'run sleep 1' })
    hFast.send({
      hook_event_name: 'PostToolUse',
      prompt_id: P1,
      tool_name: 'Bash',
      tool_response: { backgroundTaskId: 's-fast' }
    })
    const fastStop1 = hFast.send({ hook_event_name: 'Stop', prompt_id: P1, background_tasks: [] })
    expect(fastStop1?.payload.turnCompletedAt).toBeUndefined()
    vi.advanceTimersByTime(200)
    hFast.send({
      hook_event_name: 'UserPromptSubmit',
      prompt_id: P2,
      prompt: taskNotification('s-fast')
    })
    const fastStop2 = hFast.send({ hook_event_name: 'Stop', prompt_id: P2, background_tasks: [] })
    expect(fastStop2?.payload.claudeUnannouncedTurnEnd).toBeUndefined()
    expect(fastStop2?.payload.turnCompletedAt).toBeTypeOf('number')
  })

  it('promotes an unclassified turn end on late person prompt or when the lease expires (STA-16014)', () => {
    // Restart/dropped prompt mid-held-turn: Stop lands unclassified while background shell runs.
    const hExpiry = createListenerHarness(
      makePaneKey('tab-6', '66666666-6666-4666-8666-666666666666')
    )
    disposers.push(hExpiry.dispose)
    const heldStop = hExpiry.send({
      hook_event_name: 'Stop',
      prompt_id: P_RESTARTED,
      background_tasks: [
        { id: 's-long', type: 'local_bash', status: 'running', command: 'sleep 120' }
      ]
    })
    expect(heldStop?.payload.state).toBe('working')
    expect(heldStop?.payload.turnCompletedAt).toBeUndefined()
    const beforeExpiryCount = hExpiry.published.length

    vi.advanceTimersByTime(CLAUDE_OWED_TASK_NOTIFICATION_LEASE_MS - 1)
    expect(hExpiry.published).toHaveLength(beforeExpiryCount)

    vi.advanceTimersByTime(1)
    expect(hExpiry.published).toHaveLength(beforeExpiryCount + 1)
    expect(hExpiry.published.at(-1)?.payload.turnCompletedAt).toBeTypeOf('number')

    // Plain unclassified Stop after an announced held turn promotes on lease expiry.
    const hPlainExpiry = createListenerHarness(
      makePaneKey('tab-7', '77777777-7777-4777-8777-777777777777')
    )
    disposers.push(hPlainExpiry.dispose)
    hPlainExpiry.send({ hook_event_name: 'UserPromptSubmit', prompt_id: P1, prompt: 'start cron' })
    hPlainExpiry.send({ hook_event_name: 'Stop', prompt_id: P1, session_crons: [{ id: 'c1' }] })
    vi.advanceTimersByTime(5_000)
    const plainStop = hPlainExpiry.send({
      hook_event_name: 'Stop',
      prompt_id: P2,
      session_crons: []
    })
    expect(plainStop?.payload.state).toBe('done')
    expect(plainStop?.payload.claudeUnannouncedTurnEnd).toBe(true)
    expect(plainStop?.payload.turnCompletedAt).toBeUndefined()

    vi.advanceTimersByTime(CLAUDE_OWED_TASK_NOTIFICATION_LEASE_MS)
    const promoted = hPlainExpiry.published.at(-1)?.payload
    expect(promoted?.state).toBe('done')
    expect(promoted?.claudeUnannouncedTurnEnd).toBeUndefined()
    expect(promoted?.turnCompletedAt).toBeTypeOf('number')

    // Cancelled turn never earns turnCompletedAt.
    const hCancel = createListenerHarness(
      makePaneKey('tab-8', '88888888-8888-4888-8888-888888888888')
    )
    disposers.push(hCancel.dispose)
    hCancel.send({ hook_event_name: 'UserPromptSubmit', prompt_id: P1, prompt: 'work' })
    const cancelStop = hCancel.send({
      hook_event_name: 'Stop',
      prompt_id: P1,
      is_interrupt: true
    })
    expect(cancelStop?.payload.claudeUnannouncedTurnEnd).toBe(true)
    expect(cancelStop?.payload.turnCompletedAt).toBeUndefined()
  })

  it('keeps pane idle on unknown-session prompt replay after live events (STA-16017) and round-trips wire marker', () => {
    const paneKey = makePaneKey('tab-9', '99999999-9999-4999-8999-999999999999')
    const h = createListenerHarness(paneKey)
    disposers.push(h.dispose)

    h.send({ hook_event_name: 'UserPromptSubmit', prompt_id: P1, prompt: 'hello' })
    h.send({ hook_event_name: 'Stop', prompt_id: P1 })
    expect(h.state.lastStatusByPaneKey.get(paneKey)?.payload.state).toBe('done')

    const replayedForeignPrompt = h.send(
      { hook_event_name: 'UserPromptSubmit', prompt_id: P_FOREIGN, prompt: 'old session' },
      { isReplay: true, sessionId: SESSION_B }
    )
    expect(replayedForeignPrompt).toBeNull()
    expect(h.state.lastStatusByPaneKey.get(paneKey)?.payload.state).toBe('done')

    const donePayload = normalizeAgentStatusPayload({
      state: 'done',
      prompt: '',
      agentType: 'claude',
      claudeUnannouncedTurnEnd: true
    })
    expect(donePayload?.claudeUnannouncedTurnEnd).toBe(true)
    expect(pickParsedAgentStatusPayload(donePayload!).claudeUnannouncedTurnEnd).toBe(true)
    const workingPayload = normalizeAgentStatusPayload({
      state: 'working',
      prompt: '',
      agentType: 'claude',
      claudeUnannouncedTurnEnd: true
    })
    expect(workingPayload?.claudeUnannouncedTurnEnd).toBeUndefined()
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
    const promptSentCalls = () =>
      trackMock.mock.calls.filter(([name]) => name === 'agent_prompt_sent').length

    await post({ hook_event_name: 'UserPromptSubmit', prompt_id: P1, prompt: 'run sleep 20' })
    expect(promptSentCalls()).toBe(1)

    await post({
      hook_event_name: 'PostToolUse',
      prompt_id: P1,
      tool_name: 'Bash',
      tool_response: { backgroundTaskId: 's1' }
    })
    await post({ hook_event_name: 'UserPromptSubmit', prompt_id: P1, prompt: 'also check tests' })
    expect(promptSentCalls()).toBe(2)

    await post({ hook_event_name: 'UserPromptSubmit', prompt_id: P1, prompt: 'also check tests' })
    expect(promptSentCalls()).toBe(2)

    await post({
      hook_event_name: 'Stop',
      prompt_id: P1,
      background_tasks: [{ id: 's1', type: 'local_bash', status: 'running', command: 'sleep 20' }]
    })

    // Turn 2: PreToolUse opens wakeup turn, then late <task-notification> arrives -> must NOT count.
    await post({ hook_event_name: 'PreToolUse', prompt_id: P2, tool_name: 'Read' })
    await post({
      hook_event_name: 'UserPromptSubmit',
      prompt_id: P2,
      prompt: taskNotification('s1')
    })
    expect(promptSentCalls()).toBe(2)

    // Turn 3: PreToolUse beats real user prompt -> late real prompt counts (+1).
    await post({ hook_event_name: 'Stop', prompt_id: P2, background_tasks: [] })
    await post({ hook_event_name: 'PreToolUse', prompt_id: P3, tool_name: 'Read' })
    await post({ hook_event_name: 'UserPromptSubmit', prompt_id: P3, prompt: 'third prompt' })
    expect(promptSentCalls()).toBe(3)
  })

  it('routes claudeUnannouncedTurnEnd and promoted done rows cleanly for phone push vs allClearOnly workers', () => {
    const paneKey = makePaneKey('tab-news', 'aaaaaaaa-1111-4111-8111-111111111111')
    let currentRow: AgentStatusIpcPayload | null = null
    let listener:
      | ((m: { before: AgentStatusIpcPayload | null; after: AgentStatusIpcPayload | null }) => void)
      | null = null
    const detector = new AgentTransitionDetector({
      resolveTabWorktreeId: () => 'wt-1',
      subscribeToPtyExit: () => () => {},
      now: () => Date.now()
    })
    const detach = detector.attach({
      getStatusSnapshot: () => (currentRow ? [currentRow] : []),
      getStatusSnapshotForPane: (key) => (currentRow && key === paneKey ? [currentRow] : []),
      subscribeStatusRowMutations: (fn) => {
        listener = fn
        return () => {
          listener = null
        }
      }
    })
    disposers.push(detach)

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

    // Monitoring Turn 1: phone announces once on turnCompletedAt; worker waits for all-clear.
    emit({ state: 'working', stateStartedAt: 1_000 })
    emit({
      state: 'working',
      workingMode: 'monitoring',
      stateStartedAt: 1_000,
      turnCompletedAt: 2_000
    })
    expect(phoneDeliveries).toEqual([2_000])
    expect(workerDeliveries).toEqual([])

    // Wakeup Turn 2 ends unannounced: phone suppresses; allClearOnly worker receives all-clear!
    vi.advanceTimersByTime(5_000)
    emit({ state: 'done', stateStartedAt: 7_000, claudeUnannouncedTurnEnd: true })
    vi.advanceTimersByTime(2_000)
    expect(phoneDeliveries).toEqual([2_000])
    expect(workerDeliveries).toEqual([7_000])

    // Unclassified plain-done followed by promotion (done -> done): phone announces once on promotion.
    emit({ state: 'working', stateStartedAt: 10_000 })
    emit({ state: 'done', stateStartedAt: 11_000, claudeUnannouncedTurnEnd: true })
    vi.advanceTimersByTime(2_000)
    expect(phoneDeliveries).toEqual([2_000])

    emit({ state: 'done', stateStartedAt: 11_000, turnCompletedAt: 11_000 })
    vi.advanceTimersByTime(2_000)
    expect(phoneDeliveries).toEqual([2_000, 11_000])
  })

  it('drops expiry timers immediately on pane clear and drains multi-deadline cohorts cleanly', () => {
    const state = createHookListenerState()
    const expiry = new ClaudeOwedNotificationExpiryTimers(state)
    disposers.push(() => expiry.clearAll())
    const fired: string[] = []

    for (let i = 0; i < 50; i++) {
      const paneKey = makePaneKey(
        `tab-clear-${i}`,
        `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`
      )
      const body = buildBody(
        {
          session_id: SESSION_A,
          hook_event_name: 'Stop',
          prompt_id: P_RESTARTED,
          background_tasks: [{ id: `s-${i}`, type: 'local_bash', status: 'running' }]
        },
        { paneKey, tabId: `tab-clear-${i}` }
      )
      const row = normalizeHookPayload(state, 'claude', body, ENV)
      expect(row).not.toBeNull()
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
