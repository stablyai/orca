import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { OrchestrationDb } from '../db/orchestration-db'
import { readWorkerDock } from './worker-dock-read'
import { refreshWorkerDockActivity } from './worker-dock-activity'
import { AgentHookServer } from '../../../agent-hooks/server/agent-hook-server'
import {
  buildBody,
  PANE,
  postHookEvent
} from '../../../agent-hooks/server/testing/server.test-fixtures'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'

vi.mock('../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

const session = '11111111-1111-4111-8111-111111111111'
const party = `orca_session_id:${session}`
let db: OrchestrationDb
beforeEach(() => {
  db = new OrchestrationDb(':memory:')
})
afterEach(() => {
  db.close()
  vi.useRealTimers()
})

function readyWorker(handle: string, pane: string, incarnation: string): string {
  const task = db.tasks.createTask({ runId: 'run_legacy_local', spec: 'Verify journal writes' })
  const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 10,
    taskId: task.id,
    startOptions: { agent: 'codex' }
  })
  db.db
    .prepare('UPDATE dispatch_contexts SET creator_orca_session_id = ? WHERE id = ?')
    .run(session, dispatch.id)
  db.db
    .prepare("UPDATE worker_dispatches SET state = 'ready' WHERE dispatch_id = ?")
    .run(dispatch.id)
  db.db
    .prepare(
      'UPDATE dispatch_contexts SET assignee_handle = ?, assignee_pane_key = ?, process_incarnation = ? WHERE id = ?'
    )
    .run(handle, pane, incarnation, dispatch.id)
  return dispatch.id
}
const read = () => readWorkerDock(db, { party, direction: 'around' })

describe('worker dock episode clock', () => {
  it('dates a visible idle-to-running transition after background monitoring from the new turn', async () => {
    const base = 1794657600000
    vi.useFakeTimers({ now: base, toFake: ['Date'] })
    const root = mkdtempSync(join(tmpdir(), 'dock-monitor-transition-'))
    const server = new AgentHookServer()
    await server.start({ env: 'production', userDataPath: join(root, 'orca') })
    try {
      const id = readyWorker('term_hook', PANE, 'incarnation_hook')
      const sessionId = '11111111-2222-4333-8444-555555555555'
      const hook = async (payload: Record<string, unknown>): Promise<void> => {
        const response = await postHookEvent(
          server,
          buildBody({ session_id: sessionId, ...payload })
        )
        expect(response.status).toBe(204)
      }
      let statuses: AgentStatusIpcPayload[] = []
      const runtime = {
        readAgentStatusOfPanes: (panes: string[]) =>
          statuses.filter((row) => panes.includes(row.paneKey)),
        readObservedAgentStatusPaneIdentityFn: () => ({
          kind: 'observed' as const,
          dispatchId: id,
          terminalHandle: 'term_hook',
          processIncarnation: 'incarnation_hook'
        }),
        getAgentStatusTerminalHandleForPaneKey: () => 'term_hook',
        getTerminalProcessIncarnation: () => 'incarnation_hook'
      }
      await hook({ hook_event_name: 'SessionStart', source: 'startup' })
      await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'Start the release' })
      statuses = [server.getStatusSnapshotForPane(PANE)[0]!]
      refreshWorkerDockActivity(db, party, runtime)
      expect(read().rows[0]).toMatchObject({ state: 'running', changedAt: base })

      const stopAt = base + 2 * 60_000
      vi.setSystemTime(stopAt)
      await hook({
        hook_event_name: 'Stop',
        background_tasks: [{ id: 'b1', type: 'local_bash', status: 'running', command: 'sleep 60' }]
      })
      statuses = [server.getStatusSnapshotForPane(PANE)[0]!]
      refreshWorkerDockActivity(db, party, runtime)
      expect(read().rows[0]).toMatchObject({ state: 'idle', changedAt: stopAt })

      const followUpAt = base + 5 * 60_000
      vi.setSystemTime(followUpAt)
      await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'Follow up' })
      const followUp = server.getStatusSnapshotForPane(PANE)[0]!
      expect(followUp).toMatchObject({
        state: 'working',
        stateStartedAt: base,
        turnStartedAt: followUpAt
      })
      statuses = [followUp]
      refreshWorkerDockActivity(db, party, runtime)
      expect(read().rows[0]).toMatchObject({ state: 'running', changedAt: followUpAt })
    } finally {
      server.stop()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('does not backdate an idle-to-running transition whose raw start did not advance', () => {
    const base = 1794657600000
    vi.useFakeTimers({ now: base, toFake: ['Date'] })
    const id = readyWorker('term_old', 'pane_old', 'incarnation_old')
    let status: AgentStatusIpcPayload = {
      paneKey: 'pane_old',
      state: 'working',
      prompt: 'Ship it',
      connectionId: null,
      receivedAt: base,
      stateStartedAt: base,
      turnStartedAt: base
    }
    const runtime: Parameters<typeof refreshWorkerDockActivity>[2] = {
      readAgentStatusOfPanes: () => [status],
      readObservedAgentStatusPaneIdentityFn: () => ({
        kind: 'observed',
        dispatchId: id,
        terminalHandle: 'term_old',
        processIncarnation: 'incarnation_old'
      }),
      getAgentStatusTerminalHandleForPaneKey: () => 'term_old',
      getTerminalProcessIncarnation: () => 'incarnation_old'
    }
    refreshWorkerDockActivity(db, party, runtime)
    expect(read().rows[0]).toMatchObject({ state: 'running', changedAt: base })

    const stopAt = base + 2 * 60_000
    vi.setSystemTime(stopAt)
    status = {
      ...status,
      receivedAt: stopAt,
      workingMode: 'monitoring',
      backgroundCommands: ['sleep 60'],
      mainAgent: { state: 'done', outcome: 'success', stateStartedAt: stopAt }
    }
    refreshWorkerDockActivity(db, party, runtime)
    expect(read().rows[0]).toMatchObject({ state: 'idle', changedAt: stopAt })

    const followUpAt = base + 5 * 60_000
    vi.setSystemTime(followUpAt)
    status = {
      paneKey: 'pane_old',
      state: 'working',
      prompt: 'Ship it again',
      connectionId: null,
      receivedAt: followUpAt,
      stateStartedAt: base
    }
    refreshWorkerDockActivity(db, party, runtime)
    expect(read().rows[0]).toMatchObject({ state: 'running', changedAt: followUpAt })
  })

  it('keeps a continuously working row dated from its working-state start when a turn marker repeats', () => {
    const base = 1794657600000
    vi.useFakeTimers({ now: base, toFake: ['Date'] })
    const id = readyWorker('term_agy', 'pane_agy', 'incarnation_agy')
    let status: AgentStatusIpcPayload = {
      paneKey: 'pane_agy',
      state: 'working',
      prompt: 'Investigate main bug',
      connectionId: null,
      receivedAt: base,
      stateStartedAt: base,
      turnStartedAt: base
    }
    const runtime: Parameters<typeof refreshWorkerDockActivity>[2] = {
      readAgentStatusOfPanes: () => [status],
      readObservedAgentStatusPaneIdentityFn: () => ({
        kind: 'observed',
        dispatchId: id,
        terminalHandle: 'term_agy',
        processIncarnation: 'incarnation_agy'
      }),
      getAgentStatusTerminalHandleForPaneKey: () => 'term_agy',
      getTerminalProcessIncarnation: () => 'incarnation_agy'
    }
    refreshWorkerDockActivity(db, party, runtime)
    expect(read().rows[0]).toMatchObject({ state: 'running', changedAt: base })

    for (const minute of [1, 2]) {
      const at = base + minute * 60_000
      vi.setSystemTime(at)
      status = { ...status, receivedAt: at }
      refreshWorkerDockActivity(db, party, runtime)
      expect(read().rows[0]).toMatchObject({ state: 'running', changedAt: base })
    }

    // A repeated turn boundary inside the same working state (e.g. Antigravity PreInvocation) advances
    // turnStartedAt while stateStartedAt stays put; the dock must not restart its episode clock.
    const repeatedAt = base + 3 * 60_000
    vi.setSystemTime(repeatedAt)
    status = { ...status, receivedAt: repeatedAt, turnStartedAt: repeatedAt }
    refreshWorkerDockActivity(db, party, runtime)
    expect(read().rows[0]).toMatchObject({ state: 'running', changedAt: base })
  })

  it('keeps the first-observed turn date when a repeated turn marker follows on an older working state', () => {
    const base = 1794657600000
    vi.useFakeTimers({ now: base, toFake: ['Date'] })
    const id = readyWorker('term_agy_late', 'pane_agy_late', 'incarnation_agy_late')
    const firstObservedAt = base + 5 * 60_000
    vi.setSystemTime(firstObservedAt)
    let status: AgentStatusIpcPayload = {
      paneKey: 'pane_agy_late',
      state: 'working',
      prompt: 'Investigate main bug',
      connectionId: null,
      receivedAt: firstObservedAt,
      stateStartedAt: base,
      turnStartedAt: firstObservedAt
    }
    const runtime: Parameters<typeof refreshWorkerDockActivity>[2] = {
      readAgentStatusOfPanes: () => [status],
      readObservedAgentStatusPaneIdentityFn: () => ({
        kind: 'observed',
        dispatchId: id,
        terminalHandle: 'term_agy_late',
        processIncarnation: 'incarnation_agy_late'
      }),
      getAgentStatusTerminalHandleForPaneKey: () => 'term_agy_late',
      getTerminalProcessIncarnation: () => 'incarnation_agy_late'
    }
    refreshWorkerDockActivity(db, party, runtime)
    expect(read().rows[0]).toMatchObject({ state: 'running', changedAt: firstObservedAt })

    // The dock first saw this still-working row after a turn boundary, so it dated the episode from
    // turnStartedAt while stateStartedAt stayed older. A later PreInvocation keeps that date.
    const repeatedAt = base + 6 * 60_000
    vi.setSystemTime(repeatedAt)
    status = { ...status, receivedAt: repeatedAt, turnStartedAt: repeatedAt }
    refreshWorkerDockActivity(db, party, runtime)
    expect(read().rows[0]).toMatchObject({ state: 'running', changedAt: firstObservedAt })
  })

  it('dates a follow-up turn from the new turn when the dock missed background monitoring', async () => {
    const base = 1794657600000
    vi.useFakeTimers({ now: base, toFake: ['Date'] })
    const root = mkdtempSync(join(tmpdir(), 'dock-hidden-monitor-'))
    const server = new AgentHookServer()
    await server.start({ env: 'production', userDataPath: join(root, 'orca') })
    try {
      const id = readyWorker('term_hidden', PANE, 'incarnation_hidden')
      const sessionId = '11111111-2222-4333-8444-666666666666'
      const hook = async (payload: Record<string, unknown>): Promise<void> => {
        const response = await postHookEvent(
          server,
          buildBody({ session_id: sessionId, ...payload })
        )
        expect(response.status).toBe(204)
      }
      let statuses: AgentStatusIpcPayload[] = []
      const runtime = {
        readAgentStatusOfPanes: (panes: string[]) =>
          statuses.filter((row) => panes.includes(row.paneKey)),
        readObservedAgentStatusPaneIdentityFn: () => ({
          kind: 'observed' as const,
          dispatchId: id,
          terminalHandle: 'term_hidden',
          processIncarnation: 'incarnation_hidden'
        }),
        getAgentStatusTerminalHandleForPaneKey: () => 'term_hidden',
        getTerminalProcessIncarnation: () => 'incarnation_hidden'
      }
      await hook({ hook_event_name: 'SessionStart', source: 'startup' })
      await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'Start the release' })
      statuses = [server.getStatusSnapshotForPane(PANE)[0]!]
      refreshWorkerDockActivity(db, party, runtime)
      expect(read().rows[0]).toMatchObject({ state: 'running', changedAt: base })

      // The dock is hidden through background monitoring and only reads again on the follow-up turn.
      const stopAt = base + 2 * 60_000
      vi.setSystemTime(stopAt)
      await hook({
        hook_event_name: 'Stop',
        background_tasks: [{ id: 'b1', type: 'local_bash', status: 'running', command: 'sleep 60' }]
      })
      const followUpAt = base + 5 * 60_000
      vi.setSystemTime(followUpAt)
      await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'Follow up' })
      const followUp = server.getStatusSnapshotForPane(PANE)[0]!
      expect(followUp).toMatchObject({
        state: 'working',
        stateStartedAt: base,
        turnStartedAt: followUpAt
      })
      statuses = [followUp]
      refreshWorkerDockActivity(db, party, runtime)
      expect(read().rows[0]).toMatchObject({ state: 'running', changedAt: followUpAt })
    } finally {
      server.stop()
      rmSync(root, { recursive: true, force: true })
    }
  })
})
