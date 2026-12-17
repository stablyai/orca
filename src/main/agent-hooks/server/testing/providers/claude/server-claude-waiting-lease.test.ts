import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  AGENT_STATUS_STALE_AFTER_MS,
  isAgentStatusFresh
} from '../../../../../../shared/agent-status/contracts/agent-status-freshness'
import { AgentHookServer } from '../../../agent-hook-server'
import { toAgentStatusIpcPayload } from '../../../server-status-identity'
import { WAITING_HOOK_LEASE_RENEWAL_MS } from '../../../waiting-hook-lease'
import { AgentAwakeService } from '../../../../../power/agent-awake-service'
import { bindAgentAwakeToHookStatus } from '../../../../../power/agent-awake-hook-status-binding'
import { WaitingPanesTracker } from '../../../../../runtime/push/waiting-panes-tracker'
import { buildBody, GOOD_PANE, PANE, postHookEvent } from '../../server.test-fixtures'

vi.mock('electron', () => ({ powerMonitor: {}, powerSaveBlocker: {} }))
vi.mock('../../../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

const START = Date.parse('2026-01-01T00:00:00Z')
const SESSION = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const ASK_INPUT = {
  questions: [
    { question: 'Which database?', options: [{ label: 'SQLite' }, { label: 'Postgres' }] }
  ]
}

let root: string
let server: AgentHookServer
let awake: AgentAwakeService
let unbindAwake: () => void
let ptyAlive = true

const row = (paneKey = PANE) => server.getStatusSnapshotForPane(paneKey)[0]

async function hook(payload: Record<string, unknown>): Promise<void> {
  const response = await postHookEvent(server, buildBody({ session_id: SESSION, ...payload }))
  expect(response.status).toBe(204)
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  vi.setSystemTime(START)
  ptyAlive = true
  const assertion = { start: () => true, stop: () => {}, dispose: () => {} }
  awake = new AgentAwakeService({
    blocker: { start: () => 1, stop: () => {}, isStarted: () => true },
    linuxAssertion: assertion,
    macosAssertion: assertion,
    now: () => Date.now(),
    powerMonitor: null
  })
  root = mkdtempSync(join(tmpdir(), 'orca-claude-waiting-lease-'))
  server = new AgentHookServer()
  server.setLivePtyChecker(() => ptyAlive)
  await server.start({ env: 'production', userDataPath: join(root, 'orca') })
  unbindAwake = bindAgentAwakeToHookStatus(server, awake)
})

afterEach(() => {
  unbindAwake()
  awake.dispose()
  server.stop()
  rmSync(root, { recursive: true, force: true })
  vi.useRealTimers()
})

it('renews a live AskUserQuestion wait past 30 minutes while its PTY lives', async () => {
  const tracker = new WaitingPanesTracker()
  const freshnessEvents: { state: string; receivedAt: number }[] = []
  const enrichedEvents: { state: string; receivedAt: number }[] = []
  const unsubFresh = server.subscribeStatusFreshness((ev) => freshnessEvents.push(ev))
  const unsubEnriched = server.subscribeEnrichedStatus((ev) => {
    enrichedEvents.push({ state: ev.payload.state, receivedAt: ev.receivedAt })
    tracker.syncPane(ev.paneKey, toAgentStatusIpcPayload(ev), ev.receivedAt)
  })

  await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'Pick DB' })
  await hook({
    hook_event_name: 'PreToolUse',
    tool_name: 'AskUserQuestion',
    tool_input: ASK_INPUT,
    tool_use_id: 'toolu_ask_1'
  })

  const initial = row()!
  expect(initial.state).toBe('waiting')
  expect(initial.toolName).toBe('AskUserQuestion')
  expect(initial.interactivePrompt).toBeDefined()
  expect(initial.observation?.origin).toBe('hook')
  expect(awake.getWorkingAgentCount()).toBe(0)

  // Advance across four 10-minute lease ticks (45 minutes total > 30-minute TTL).
  for (
    let elapsed = WAITING_HOOK_LEASE_RENEWAL_MS;
    elapsed <= 40 * 60_000;
    elapsed += WAITING_HOOK_LEASE_RENEWAL_MS
  ) {
    await vi.advanceTimersByTimeAsync(WAITING_HOOK_LEASE_RENEWAL_MS)
  }
  await vi.advanceTimersByTimeAsync(5 * 60_000)

  const after45m = row()!
  expect(after45m.state).toBe('waiting')
  expect(after45m.stateStartedAt).toBe(initial.stateStartedAt)
  expect(after45m.observation?.origin).toBe('hook')
  expect(after45m.observation?.kind).toBe('snapshot')
  expect(after45m.toolName).toBe('AskUserQuestion')
  expect(after45m.interactivePrompt).toBe(initial.interactivePrompt)
  expect(after45m.receivedAt).toBeGreaterThan(initial.receivedAt)
  expect(
    isAgentStatusFresh(
      { updatedAt: after45m.receivedAt, evidenceObservedAt: after45m.evidenceObservedAt },
      Date.now(),
      AGENT_STATUS_STALE_AFTER_MS
    )
  ).toBe(true)
  expect(freshnessEvents.filter((e) => e.state === 'waiting').length).toBeGreaterThanOrEqual(4)
  expect(enrichedEvents.filter((e) => e.state === 'waiting').length).toBeGreaterThanOrEqual(4)
  expect(tracker.reconcile(Date.now()).count).toBe(1)
  expect(awake.getWorkingAgentCount()).toBe(0)

  // Answering the question after 45 minutes still succeeds because receivedAt stayed fresh.
  expect(
    server.inferQuestionAnswered({
      paneKey: PANE,
      baselineUpdatedAt: after45m.receivedAt,
      baselineStateStartedAt: after45m.stateStartedAt,
      baselinePrompt: after45m.prompt,
      baselineAgentType: after45m.agentType
    })
  ).toBe(true)
  expect(row()?.state).toBe('working')

  unsubFresh()
  unsubEnriched()
})

it('stops renewing once the PTY disconnects or PostToolUse transitions to working', async () => {
  await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'Pick DB' })
  await hook({
    hook_event_name: 'PreToolUse',
    tool_name: 'AskUserQuestion',
    tool_input: ASK_INPUT,
    tool_use_id: 'toolu_ask_2'
  })

  // Closing the PTY stops further lease renewals, allowing the static snapshot to age out after 30 min.
  ptyAlive = false
  const receivedBeforeClose = row()!.receivedAt
  await vi.advanceTimersByTimeAsync(AGENT_STATUS_STALE_AFTER_MS + 60_000)
  const afterClose = row()!
  expect(afterClose.receivedAt).toBe(receivedBeforeClose)
  expect(
    isAgentStatusFresh(
      { updatedAt: afterClose.receivedAt, evidenceObservedAt: afterClose.evidenceObservedAt },
      Date.now(),
      AGENT_STATUS_STALE_AFTER_MS
    )
  ).toBe(false)

  // Re-entering with a live PTY and finishing with PostToolUse also cancels the waiting lease.
  ptyAlive = true
  await hook({
    hook_event_name: 'PreToolUse',
    tool_name: 'AskUserQuestion',
    tool_input: ASK_INPUT,
    tool_use_id: 'toolu_ask_3'
  })
  const waitingFreshness = vi.fn()
  const unsub = server.subscribeStatusFreshness((ev) => {
    if (ev.state === 'waiting') {
      waitingFreshness(ev)
    }
  })
  await hook({
    hook_event_name: 'PostToolUse',
    tool_name: 'AskUserQuestion',
    tool_input: ASK_INPUT,
    tool_use_id: 'toolu_ask_3'
  })
  expect(row()?.state).toBe('working')
  await vi.advanceTimersByTimeAsync(WAITING_HOOK_LEASE_RENEWAL_MS * 2)
  expect(waitingFreshness).not.toHaveBeenCalled()
  unsub()
})

it('renews a Claude hook wait on OSC 7501 lease tick while keeping hook origin, and ignores OpenCode', async () => {
  await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'Pick DB' })
  await hook({
    hook_event_name: 'PreToolUse',
    tool_name: 'AskUserQuestion',
    tool_input: ASK_INPUT,
    tool_use_id: 'toolu_ask_osc'
  })

  const beforeOsc = row()!
  await vi.advanceTimersByTimeAsync(60_000)
  const freshness = vi.fn()
  const enriched = vi.fn()
  const unsubFresh = server.subscribeStatusFreshness(freshness)
  const unsubEnriched = server.subscribeEnrichedStatus(enriched)

  server.ingestTerminalStatus({
    paneKey: PANE,
    tabId: 'tab-1',
    worktreeId: 'wt-1',
    connectionId: null,
    fromProgramStatus: true,
    renewsProgramStatusLease: true,
    payload: { agentType: 'claude', state: 'waiting', prompt: '' }
  })

  const afterOsc = row()!
  expect(afterOsc.receivedAt).toBeGreaterThan(beforeOsc.receivedAt)
  expect(afterOsc.observation?.origin).toBe('hook')
  expect(freshness).toHaveBeenCalledTimes(1)
  expect(enriched).toHaveBeenCalledTimes(1)

  // OpenCode's OSC 7501 is folder-wide and must never renew another pane's hook row.
  const ocResponse = await postHookEvent(
    server,
    buildBody(
      {
        sessionID: 'oc-session-1',
        hook_event_name: 'PermissionRequest',
        root_state: 'waiting'
      },
      { paneKey: GOOD_PANE, tabId: 'tab-good' }
    ),
    '/hook/opencode'
  )
  expect(ocResponse.status).toBe(204)
  const beforeOcOsc = row(GOOD_PANE)!
  expect(beforeOcOsc).toBeDefined()
  await vi.advanceTimersByTimeAsync(60_000)
  freshness.mockClear()
  server.ingestTerminalStatus({
    paneKey: GOOD_PANE,
    tabId: 'tab-good',
    worktreeId: 'wt-1',
    connectionId: null,
    fromProgramStatus: true,
    renewsProgramStatusLease: true,
    payload: { agentType: 'opencode', state: 'waiting', prompt: '' }
  })
  expect(row(GOOD_PANE)?.receivedAt).toBe(beforeOcOsc.receivedAt)
  expect(freshness).not.toHaveBeenCalled()

  unsubFresh()
  unsubEnriched()
})

it('does not renew a static waiting row when no live PTY checker is attached', async () => {
  server.setLivePtyChecker(null)
  await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'Pick DB' })
  await hook({
    hook_event_name: 'PreToolUse',
    tool_name: 'AskUserQuestion',
    tool_input: ASK_INPUT,
    tool_use_id: 'toolu_static'
  })

  const initial = row()!
  await vi.advanceTimersByTimeAsync(AGENT_STATUS_STALE_AFTER_MS + 60_000)
  const after = row()!
  expect(after.receivedAt).toBe(initial.receivedAt)
  expect(
    isAgentStatusFresh(
      { updatedAt: after.receivedAt, evidenceObservedAt: after.evidenceObservedAt },
      Date.now(),
      AGENT_STATUS_STALE_AFTER_MS
    )
  ).toBe(false)
})
