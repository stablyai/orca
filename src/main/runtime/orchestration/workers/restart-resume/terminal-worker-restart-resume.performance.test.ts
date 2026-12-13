import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import { TerminalWorkerRestartResume } from './terminal-worker-restart-resume'

let db: OrchestrationDb | undefined
afterEach(() => {
  db?.close()
  db = undefined
})

function seedWorkers(count: number): { dispatchId: string; paneKey: string; sessionId: string }[] {
  db = new OrchestrationDb(':memory:')
  const run = db.createRun({
    objective: 'perf-hold-scale',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: 'tab_c:leaf_c'
  })
  const rows: { dispatchId: string; paneKey: string; sessionId: string }[] = []
  for (let i = 0; i < count; i += 1) {
    const task = db.createTask({ spec: `worker ${i}`, runId: run.id })
    const { dispatch } = db.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskId: task.id,
      startOptions: { topology: 'current', agent: 'claude' }
    })
    const paneKey = `tab_${i}:leaf_${i}`
    const sessionId = `session-${i}`
    db.prepareStartingWorkerAuthority({
      dispatchId: dispatch.id,
      handle: `term_old_${i}`,
      paneKey,
      processIncarnation: `pty-${i}:old`,
      worktreeId: 'repo::/tmp/repo',
      setupState: 'not_applicable',
      effects: [],
      terminalOwnership: 'created'
    })
    db.markWorkerDispatchReady(dispatch.id)
    db.db
      .prepare(
        'UPDATE worker_terminal_resources SET resume_session = ? WHERE owner_dispatch_id = ?'
      )
      .run(
        JSON.stringify({
          agent: 'claude',
          providerSession: { key: 'session_id', id: sessionId },
          connectionId: null
        }),
        dispatch.id
      )
    rows.push({ dispatchId: dispatch.id, paneKey, sessionId })
  }
  return rows
}

describe('TerminalWorkerRestartResume in-place hold scaling contract', () => {
  for (const count of [100, 1000]) {
    it(`admits ${count} replacement holds linearly and avoids scanning unrelated holders on session notifications`, async () => {
      const workers = seedWorkers(count)
      const paneSessions = vi.fn((): readonly string[] => [])
      const handleForPane = vi.fn((paneKey: string) => `term_new_${paneKey}`)
      const timers: (() => void)[] = []
      const resume = new TerminalWorkerRestartResume({
        getDb: () => db ?? null,
        resumeWorkOnRestart: () => true,
        reopen: async () => null,
        closeTerminal: async () => undefined,
        reportResting: async () => undefined,
        reportContinueWithheld: async () => undefined,
        decideHeldRest: () => {},
        offersChanged: () => {},
        terminalAuthority: (handle) => ({
          paneKey: handle.replace('term_new_', ''),
          processIncarnation: `${handle}:new`
        }),
        handleForPane,
        paneConversation: () => 'own',
        paneSessions,
        waitForAgentReady: async () => true,
        sendPrompt: async () => true,
        setTimer: (run) => {
          timers.push(run)
          return { cancel: () => {} }
        }
      })

      for (const w of workers) {
        expect(
          resume.holdInPlace(w.dispatchId, w.paneKey, `pty-${w.paneKey}:old`, vi.fn(), {
            replaced: true
          })
        ).toBe(true)
      }
      // Linear admission: exactly 1 paneSessions read per admitted hold (not H(H+1)/2).
      expect(paneSessions).toHaveBeenCalledTimes(count)

      // Unrelated notification visits zero held workers.
      handleForPane.mockClear()
      resume.observePaneAgents([{ paneKey: 'tab_unrelated:leaf_unrelated', sessionId: 'other' }])
      expect(handleForPane).not.toHaveBeenCalled()

      // Localized notification promotes only the matching worker and clears its hold.
      const first = workers[0]!
      resume.observePaneAgents([{ paneKey: first.paneKey, sessionId: first.sessionId }])
      await vi.waitFor(() =>
        expect(db!.getDispatchContextById(first.dispatchId)?.consumer_generation).toBe(2)
      )
      expect(handleForPane).toHaveBeenCalledTimes(1)
      expect(resume.isHeld(first.dispatchId)).toBe(false)

      // Timeout expires all remaining holds cleanly.
      for (const expire of timers) {
        expire()
      }
      expect(workers.some((w) => resume.isHeld(w.dispatchId))).toBe(false)
    })
  }
})
