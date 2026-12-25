// Incident (#47149, guarded in #80066): worker dock activity refresh and re-subscription must stay
// in memory with O(1) SQL reads and zero SQLite writes per status update regardless of worker count.
import { expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { countIo, expectIoAtScale } from '#shared/testing/operation-count.test-support'
import { OrchestrationDb } from '../db/orchestration-db'
import { refreshWorkerDockActivity, workerDockActivitySource } from './worker-dock-activity'
import { subscribeWorkerDock } from './worker-dock-stream'

const source = '11111111-1111-4111-8111-111111111111'
const party = `orca_session_id:${source}`

it('refreshes and re-subscribes worker dock activity in O(1) SQL reads with zero SQLite writes', async () => {
  const tTurn1 = Date.parse('2026-12-24T11:43:50Z')
  const tTurn2 = Date.parse('2026-12-24T11:48:09Z')
  const tReopen = Date.parse('2026-12-24T11:51:10Z')
  vi.useFakeTimers({ now: tTurn1, toFake: ['Date'] })
  const io = countIo()
  try {
    await expectIoAtScale(
      (size) => {
        const db = new OrchestrationDb(':memory:')
        const statuses = new Map<string, AgentStatusIpcPayload>()
        const bindings = new Map<
          string,
          { dispatchId: string; terminalHandle: string; processIncarnation: string }
        >()
        for (let i = 0; i < size; i += 1) {
          const task = db.createTask({ runId: 'run_legacy_local', spec: `Worker ${i}` })
          const { dispatch } = db.createStartingWorkerDispatch({
            creator: { kind: 'system' },
            maxDepth: 10,
            taskId: task.id,
            startOptions: { agent: 'claude' }
          })
          const handle = `term_worker_${i}`
          const paneKey = `pane_worker_${i}`
          const incarnation = `incarnation_${i}`
          db.db
            .prepare('UPDATE dispatch_contexts SET creator_orca_session_id = ? WHERE id = ?')
            .run(source, dispatch.id)
          db.db
            .prepare("UPDATE worker_dispatches SET state = 'ready' WHERE dispatch_id = ?")
            .run(dispatch.id)
          db.db
            .prepare(
              'UPDATE dispatch_contexts SET assignee_handle = ?, assignee_pane_key = ?, process_incarnation = ? WHERE id = ?'
            )
            .run(handle, paneKey, incarnation, dispatch.id)
          bindings.set(paneKey, {
            dispatchId: dispatch.id,
            terminalHandle: handle,
            processIncarnation: incarnation
          })
          statuses.set(paneKey, {
            paneKey,
            state: 'working',
            prompt: `Turn 1 for ${i}`,
            connectionId: null,
            structuredHost: 'owned',
            receivedAt: tTurn1,
            stateStartedAt: tTurn1,
            visibleStateStartedAt: tTurn1
          })
        }
        const liveRuntime = {
          readAgentStatusOfPanes: (panes: readonly string[]) =>
            panes.flatMap((pane) => {
              const row = statuses.get(pane)
              return row ? [row] : []
            }),
          readObservedAgentStatusPaneIdentityFn: (pane: string) => {
            const binding = bindings.get(pane)
            return binding
              ? { kind: 'observed' as const, ...binding }
              : { kind: 'unobserved' as const }
          },
          getAgentStatusTerminalHandleForPaneKey: (pane: string) =>
            bindings.get(pane)?.terminalHandle,
          getTerminalProcessIncarnation: (handle: string) =>
            [...bindings.values()].find((entry) => entry.terminalHandle === handle)
              ?.processIncarnation ?? null,
          subscribeAgentStatusRowChanges: () => () => {}
        }
        // Prime initial dock subscription, then simulate switching away and a follow-up turn.
        vi.setSystemTime(tTurn1)
        const stopFirst = subscribeWorkerDock(
          db,
          party,
          () => {},
          workerDockActivitySource(db, party, liveRuntime),
          true,
          true
        )
        stopFirst()
        for (const [paneKey, status] of statuses) {
          statuses.set(paneKey, {
            ...status,
            prompt: `Turn 2 for ${paneKey}`,
            receivedAt: tReopen,
            stateStartedAt: tTurn2,
            visibleStateStartedAt: tTurn2
          })
        }
        vi.setSystemTime(tReopen)
        const totalChanges = db.db.prepare('SELECT total_changes() AS n')
        const changesBefore = Number(totalChanges.get()?.n ?? 0)
        io.spy('sql', db.db, 'prepare')
        return { db, liveRuntime, totalChanges, changesBefore }
      },
      ({ db, liveRuntime, totalChanges, changesBefore }) => {
        refreshWorkerDockActivity(db, party, liveRuntime)
        expect(Number(totalChanges.get()?.n ?? 0)).toBe(changesBefore)
      },
      {
        n: 5,
        io,
        ceiling: { sql: 1, fs: 0, rpc: 0 },
        cleanup: ({ db }) => {
          db.close()
        }
      }
    )
  } finally {
    io.restore()
    vi.useRealTimers()
  }
})
