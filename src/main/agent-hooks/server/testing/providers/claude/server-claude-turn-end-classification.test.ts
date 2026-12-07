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
import { settleExpiredUnclassifiedClaudeTurnEnd } from '../../../../../../shared/agent-hook-listener/providers/claude/lifecycle/claude-held-turn-end'
import { CLAUDE_OWED_TASK_NOTIFICATION_LEASE_MS } from '../../../../../../shared/agent-hook-listener/providers/claude/background-tasks/claude-owed-task-notifications'
import {
  normalizeAgentStatusPayload,
  pickParsedAgentStatusPayload
} from '../../../../../../shared/agent-status/contracts/agent-status-types'
import { hookRowTransition } from '../../../../../../shared/agent-status/lifecycle/agent-transitions'
import { AGENT_STATUS_2A_CURRENT_PRODUCER_MODE } from '../../../../../../shared/agent-status/transport/agent-status-legacy-adapter'
import type { AgentStatusIpcPayload } from '../../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { makePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import { TerminalAgentTurnNews } from '../../../../../runtime/push/notifications/terminal-agent-turn-news'
import { AgentHookServer } from '../../../agent-hook-server'
import { buildBody, PANE, postHookEvent } from '../../server.test-fixtures'

const trackMock = vi.hoisted(() => vi.fn())
vi.mock('../../../../../telemetry/client', () => ({ track: trackMock }))
vi.mock('../../../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

const [S_A, S_B] = ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb']
const [P1, P2, P3, P4, P5] = [1, 2, 3, 4, 5].map(
  (n) => `${n}`.repeat(8) + `-${n}${n}${n}${n}-4${n}${n}${n}-8${n}${n}${n}-${n}`.padEnd(28, `${n}`)
)
const ENV = 'production'

const note = (id: string) =>
  `<task-notification><task-id>${id}</task-id><status>completed</status></task-notification>`
const ask = (prompt_id: string, text: string) => ({
  hook_event_name: 'UserPromptSubmit',
  prompt_id,
  prompt: text
})
const bgShell = (prompt_id: string, backgroundTaskId: string) => ({
  hook_event_name: 'PostToolUse',
  prompt_id,
  tool_name: 'Bash',
  tool_response: { backgroundTaskId }
})
const shell = (id: string) => ({ id, type: 'local_bash', status: 'running', command: 'sleep 20' })
const stop = (prompt_id: string, extra: Record<string, unknown> = {}) => ({
  hook_event_name: 'Stop',
  prompt_id,
  ...extra
})
const pane = (tab: string, n: number) =>
  makePaneKey(tab, `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`)

function harness(paneKey: string = PANE) {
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
    opts: { isReplay?: boolean; sessionId?: string } = {}
  ) => {
    const body = buildBody(
      { session_id: opts.sessionId ?? S_A, ...hookPayload },
      { paneKey, tabId: paneKey.split(':')[0] }
    )
    const row = normalizeHookPayload(state, 'claude', body, ENV, { isReplay: opts.isReplay })
    if (row) {
      deliver(row)
      expiry.arm(paneKey, (restated) => deliver(restated))
    }
    return row
  }
  return { state, published, expiry, send, dispose: () => expiry.clearAll() }
}

describe('Claude turn-end classification invariants (STA-16018, STA-16014, STA-16013, STA-16017)', () => {
  const disposers: (() => void)[] = []
  const mk = (paneKey?: string) => {
    const h = harness(paneKey)
    disposers.push(h.dispose)
    return h
  }
  const startMonitored = (h: ReturnType<typeof mk>, id = 's1') => {
    h.send(ask(P1, 'run sleep 20'))
    h.send(bgShell(P1, id))
    return h.send(stop(P1, { background_tasks: [shell(id)] }))
  }

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(1_700_000_000_000)
    trackMock.mockReset()
  })

  afterEach(() => {
    for (const d of disposers.splice(0)) {
      d()
    }
    vi.useRealTimers()
  })

  it('announces monitoring-shell turns once and suppresses wakeups except StopFailure (STA-16018)', () => {
    const h = mk()
    expect(startMonitored(h)?.payload.turnCompletedAt).toBeTypeOf('number')
    vi.advanceTimersByTime(20_000)
    h.send(ask(P2, note('s1')))
    const s2 = h.send(stop(P2, { background_tasks: [] }))
    expect(s2?.payload).toMatchObject({ state: 'done', claudeUnannouncedTurnEnd: true })
    expect(s2?.payload.turnCompletedAt).toBeUndefined()
    expect(hookRowTransition('working', 'done', s2!.payload)).toBe('turn-finished')

    // Wakeup StopFailure on plain done still announces.
    const hFail = mk(pane('tab-fail', 1))
    startMonitored(hFail)
    vi.advanceTimersByTime(20_000)
    hFail.send(ask(P2, note('s1')))
    const fail = hFail.send({
      hook_event_name: 'StopFailure',
      prompt_id: P2,
      error: 'rate_limit',
      background_tasks: []
    })
    expect(fail?.payload.claudeUnannouncedTurnEnd).toBeUndefined()
    expect(fail?.payload.turnCompletedAt).toBeTypeOf('number')

    // Wakeup Stop beats late <task-notification> -> pane stays working, then late wakeup settles to unannounced done.
    const hLate = mk(pane('tab-late', 2))
    startMonitored(hLate)
    vi.advanceTimersByTime(20_000)
    const lateStop = hLate.send(stop(P2, { background_tasks: [] }))
    expect(lateStop?.payload.state).toBe('working')
    expect(lateStop?.payload.turnCompletedAt).toBeUndefined()
    const late = hLate.send(ask(P2, note('s1')))
    expect(late?.payload).toMatchObject({ state: 'done', claudeUnannouncedTurnEnd: true })
    expect(late?.payload.turnCompletedAt).toBeUndefined()

    // Two-shell cascade: final wakeup stays unannounced.
    const hTwo = mk(pane('tab-two', 3))
    hTwo.send(ask(P1, 'two sleeps'))
    hTwo.send(bgShell(P1, 's1'))
    hTwo.send(bgShell(P1, 's2'))
    const two1 = hTwo.send(stop(P1, { background_tasks: [shell('s1'), shell('s2')] }))
    expect(two1?.payload.turnCompletedAt).toBeTypeOf('number')
    hTwo.send(ask(P2, note('s1')))
    expect(
      hTwo.send(stop(P2, { background_tasks: [shell('s2')] }))?.payload.turnCompletedAt
    ).toBeUndefined()
    hTwo.send(ask(P3, note('s2')))
    expect(hTwo.send(stop(P3, { background_tasks: [] }))?.payload.claudeUnannouncedTurnEnd).toBe(
      true
    )

    // Promptless wakeup after an already-announced held turn (owed shell, cron/monitor, or multi-shell) must not announce at lease expiry.
    const hNoPromptOwed = mk(pane('tab-noprompt', 12))
    startMonitored(hNoPromptOwed)
    vi.advanceTimersByTime(20_000)
    expect(
      hNoPromptOwed.send(stop(P2, { background_tasks: [] }))?.payload.turnCompletedAt
    ).toBeUndefined()
    vi.advanceTimersByTime(CLAUDE_OWED_TASK_NOTIFICATION_LEASE_MS + 1_000)
    expect(hNoPromptOwed.published.at(-1)?.payload).toMatchObject({
      state: 'done',
      claudeUnannouncedTurnEnd: true
    })
    expect(hNoPromptOwed.published.at(-1)?.payload.turnCompletedAt).toBeUndefined()

    const hNoPromptCron = mk(pane('tab-noprompt-cron', 13))
    hNoPromptCron.send(ask(P1, 'watch cron'))
    expect(
      hNoPromptCron.send(stop(P1, { session_crons: [{ id: 'c1' }] }))?.payload.turnCompletedAt
    ).toBeTypeOf('number')
    vi.advanceTimersByTime(20_000)
    const noPromptCronStop = hNoPromptCron.send(stop(P2, { session_crons: [] }))
    expect(noPromptCronStop?.payload).toMatchObject({
      state: 'done',
      claudeUnannouncedTurnEnd: true
    })
    vi.advanceTimersByTime(CLAUDE_OWED_TASK_NOTIFICATION_LEASE_MS + 1_000)
    expect(hNoPromptCron.published.at(-1)?.payload.turnCompletedAt).toBeUndefined()
    expect(hNoPromptCron.published.at(-1)?.payload.claudeUnannouncedTurnEnd).toBe(true)

    const hNoPromptTwo = mk(pane('tab-noprompt-two', 14))
    hNoPromptTwo.send(ask(P1, 'two sleeps'))
    hNoPromptTwo.send(bgShell(P1, 's1'))
    hNoPromptTwo.send(bgShell(P1, 's2'))
    expect(
      hNoPromptTwo.send(stop(P1, { background_tasks: [shell('s1'), shell('s2')] }))?.payload
        .turnCompletedAt
    ).toBeTypeOf('number')
    vi.advanceTimersByTime(10_000)
    expect(
      hNoPromptTwo.send(stop(P2, { background_tasks: [shell('s2')] }))?.payload.turnCompletedAt
    ).toBeUndefined()
    vi.advanceTimersByTime(CLAUDE_OWED_TASK_NOTIFICATION_LEASE_MS + 1_000)
    expect(hNoPromptTwo.published.at(-1)?.payload.turnCompletedAt).toBeUndefined()

    // Earlier owed expiry while an unclassified deadline is still pending must keep heldTurnAnnounced until the later deadline settles.
    const earlyKey = pane('tab-early-owed', 15)
    const hEarlyOwed = mk(earlyKey)
    startMonitored(hEarlyOwed)
    hEarlyOwed.send(stop(P2, { background_tasks: [] }))
    const earlyLead = hEarlyOwed.state.claudeLeadStateByPaneKey.get(earlyKey)!
    earlyLead.unclassifiedTurnCompletedAt = Date.now() + 20_000
    expect(
      settleExpiredUnclassifiedClaudeTurnEnd(
        hEarlyOwed.state,
        earlyKey,
        Date.now() + CLAUDE_OWED_TASK_NOTIFICATION_LEASE_MS
      )
    ).toBe(false)
    expect(earlyLead.heldTurnAnnounced).toBe(true)
    expect(
      settleExpiredUnclassifiedClaudeTurnEnd(
        hEarlyOwed.state,
        earlyKey,
        Date.now() + CLAUDE_OWED_TASK_NOTIFICATION_LEASE_MS + 20_000
      )
    ).toBe(false)
    expect(earlyLead.turnCompletedAt).toBeUndefined()
    expect(earlyLead.unannouncedTurnEnd).toBe(true)

    // Unannounced Turn 1 (subagent or fast owed shell) -> wakeup Turn 2 announces once.
    const hAgent = mk(pane('tab-agent', 4))
    hAgent.send(ask(P1, 'spawn helper'))
    hAgent.send({ hook_event_name: 'SubagentStart', agent_id: 'a1' })
    hAgent.send({
      hook_event_name: 'PostToolUse',
      prompt_id: P1,
      tool_name: 'Agent',
      tool_response: { isAsync: true, agentId: 'a1' }
    })
    const aStop = hAgent.send(
      stop(P1, { background_tasks: [{ id: 'a1', type: 'local_agent', status: 'running' }] })
    )
    expect(aStop?.payload.turnCompletedAt).toBeUndefined()
    hAgent.send({ hook_event_name: 'SubagentStop', agent_id: 'a1' })
    hAgent.send(ask(P2, note('a1')))
    expect(hAgent.send(stop(P2, { background_tasks: [] }))?.payload.turnCompletedAt).toBeTypeOf(
      'number'
    )

    const hFast = mk(pane('tab-fast', 5))
    hFast.send(ask(P1, 'sleep 1'))
    hFast.send(bgShell(P1, 'sf'))
    expect(hFast.send(stop(P1, { background_tasks: [] }))?.payload.turnCompletedAt).toBeUndefined()
    hFast.send(ask(P2, note('sf')))
    expect(hFast.send(stop(P2, { background_tasks: [] }))?.payload.turnCompletedAt).toBeTypeOf(
      'number'
    )
  })

  it('expires unclassified ends after lease, suppresses cancels, drops cleared timers, and guards replays (STA-16014, STA-16017)', () => {
    const hExp = mk(pane('tab-exp', 6))
    expect(
      hExp.send(stop(P4, { background_tasks: [shell('s-long')] }))?.payload.turnCompletedAt
    ).toBeUndefined()
    const before = hExp.published.length
    vi.advanceTimersByTime(CLAUDE_OWED_TASK_NOTIFICATION_LEASE_MS - 1)
    expect(hExp.published).toHaveLength(before)
    vi.advanceTimersByTime(1)
    expect(hExp.published.at(-1)?.payload.turnCompletedAt).toBeTypeOf('number')

    // Late person prompt arriving before lease expiry still promotes an unclassified plain done after an announced held turn.
    const hPlain = mk(pane('tab-plain', 7))
    hPlain.send(ask(P1, 'start cron'))
    hPlain.send(stop(P1, { session_crons: [{ id: 'c1' }] }))
    expect(hPlain.send(stop(P2, { session_crons: [] }))?.payload.claudeUnannouncedTurnEnd).toBe(
      true
    )
    const promoted = hPlain.send(ask(P2, 'follow-up question'))
    expect(promoted?.payload.claudeUnannouncedTurnEnd).toBeUndefined()
    expect(promoted?.payload.turnCompletedAt).toBeTypeOf('number')

    const hCancel = mk(pane('tab-cancel', 8))
    hCancel.send(ask(P1, 'work'))
    const cancelled = hCancel.send(stop(P1, { is_interrupt: true }))
    expect(cancelled?.payload.claudeUnannouncedTurnEnd).toBe(true)
    expect(cancelled?.payload.turnCompletedAt).toBeUndefined()

    const clearKey = pane('tab-clear', 9)
    const hClear = mk(clearKey)
    hClear.send(stop(P4, { background_tasks: [shell('s-clr')] }))
    const countBeforeClear = hClear.published.length
    hClear.expiry.clear(clearKey)
    vi.advanceTimersByTime(CLAUDE_OWED_TASK_NOTIFICATION_LEASE_MS + 1_000)
    expect(hClear.published).toHaveLength(countBeforeClear)

    // STA-16017 unknown-session replay leaves pane idle; wire marker round-trips only on done.
    const replayKey = pane('tab-replay', 10)
    const hReplay = mk(replayKey)
    hReplay.send(ask(P1, 'hello'))
    hReplay.send(stop(P1))
    expect(hReplay.send(ask(P5, 'old'), { isReplay: true, sessionId: S_B })).toBeNull()
    expect(hReplay.state.lastStatusByPaneKey.get(replayKey)?.payload.state).toBe('done')
    const wire = (state: 'done' | 'working') =>
      normalizeAgentStatusPayload({
        state,
        prompt: '',
        agentType: 'claude',
        claudeUnannouncedTurnEnd: true
      })
    expect(pickParsedAgentStatusPayload(wire('done')!).claudeUnannouncedTurnEnd).toBe(true)
    expect(wire('working')?.claudeUnannouncedTurnEnd).toBeUndefined()
  })

  it('counts mid-turn and late-renamed user prompts without wakeups (STA-16013) and routes TerminalAgentTurnNews', async () => {
    const newsKey = pane('tab-news', 11)
    let row: AgentStatusIpcPayload | null = null
    const setTimer = (run: () => void, ms: number) => {
      const id = setTimeout(run, ms)
      return { cancel: () => clearTimeout(id) }
    }
    const phone: (number | undefined)[] = []
    const worker: number[] = []
    const readHookRow = (k: string) => (k === newsKey ? row : null)
    const phoneNews = new TerminalAgentTurnNews({
      readHookRow,
      prepare: (x) => x,
      deliver: (_x, r) => phone.push(r.turnCompletedAt),
      setTimer
    })
    const workerNews = new TerminalAgentTurnNews({
      readHookRow,
      prepare: (x) => x,
      deliver: (_x, r) => worker.push(r.stateStartedAt),
      setTimer,
      allClearOnly: true
    })
    disposers.push(
      () => phoneNews.dispose(),
      () => workerNews.dispose()
    )
    const ws = { worktreeId: 'wt-1', sshHostId: null, source: 'live' as const }
    const setRow = (
      patch: Partial<AgentStatusIpcPayload> & Pick<AgentStatusIpcPayload, 'state'>
    ) => {
      row = {
        paneKey: newsKey,
        connectionId: null,
        receivedAt: Date.now(),
        stateStartedAt: Date.now(),
        prompt: 'w',
        agentType: 'claude',
        worktreeId: 'wt-1',
        ...patch
      }
    }
    const feed = (change: Parameters<typeof phoneNews.observe>[0]) => {
      phoneNews.observe(change)
      workerNews.observe(change)
    }
    setRow({ state: 'working', stateStartedAt: 1_000 })
    feed({
      kind: 'moved',
      paneKey: newsKey,
      from: 'rest',
      to: 'working',
      transition: null,
      workspace: ws,
      at: 1_000
    })
    feed({ kind: 'observed', paneKey: newsKey, phase: 'working', workspace: ws, at: 1_000 })
    setRow({
      state: 'working',
      workingMode: 'monitoring',
      stateStartedAt: 1_000,
      turnCompletedAt: 2_000
    })
    feed({ kind: 'observed', paneKey: newsKey, phase: 'working', workspace: ws, at: 2_000 })
    expect(phone).toEqual([2_000])
    setRow({ state: 'done', stateStartedAt: 7_000, claudeUnannouncedTurnEnd: true })
    feed({
      kind: 'moved',
      paneKey: newsKey,
      from: 'working',
      to: 'done',
      transition: 'turn-finished',
      workspace: ws,
      at: 7_000
    })
    vi.advanceTimersByTime(2_000)
    expect(phone).toEqual([2_000])
    expect(worker).toEqual([7_000])
    setRow({ state: 'done', stateStartedAt: 7_000, turnCompletedAt: 7_000 })
    feed({ kind: 'observed', paneKey: newsKey, phase: 'done', workspace: ws, at: 8_000 })
    vi.advanceTimersByTime(2_000)
    expect(phone).toEqual([2_000, 7_000])

    vi.useRealTimers()
    const root = mkdtempSync(join(tmpdir(), 'orca-claude-prompt-telemetry-'))
    const server = new AgentHookServer()
    disposers.push(() => {
      server.stop()
      rmSync(root, { recursive: true, force: true })
    })
    await server.start({ env: ENV, userDataPath: join(root, 'orca') })
    const post = async (hookPayload: Record<string, unknown>) =>
      expect(
        (await postHookEvent(server, buildBody({ session_id: S_A, ...hookPayload }))).status
      ).toBe(204)
    const count = () => trackMock.mock.calls.filter(([n]) => n === 'agent_prompt_sent').length
    await post(ask(P1, 'run sleep 20'))
    await post(bgShell(P1, 's1'))
    await post(ask(P1, 'also check tests'))
    expect(count()).toBe(2)
    await post(ask(P1, 'also check tests'))
    expect(count()).toBe(2)
    await post(stop(P1, { background_tasks: [shell('s1')] }))
    await post({ hook_event_name: 'PreToolUse', prompt_id: P2, tool_name: 'Read' })
    await post(ask(P2, note('s1')))
    expect(count()).toBe(2)
    await post(stop(P2, { background_tasks: [] }))
    await post({ hook_event_name: 'PreToolUse', prompt_id: P3, tool_name: 'Read' })
    await post(ask(P3, 'also check tests'))
    expect(count()).toBe(3)
  })
})
