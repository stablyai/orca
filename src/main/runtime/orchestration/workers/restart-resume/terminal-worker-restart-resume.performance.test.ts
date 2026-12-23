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

function restartResume(
  paneSessions: () => readonly string[],
  handleForPane: (paneKey: string) => string | null,
  timers: (() => void)[]
): TerminalWorkerRestartResume {
  return new TerminalWorkerRestartResume({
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
}

describe('TerminalWorkerRestartResume in-place hold scaling contract', () => {
  it.each([100, 1000])('visits only the selected pane with %i unrelated holds', (count) => {
    const workers = seedWorkers(count + 1)
    const resume = restartResume(
      () => [],
      () => null,
      []
    )
    for (const w of workers) {
      resume.holdAcrossPaneRestart(w.dispatchId, w.paneKey, `${w.paneKey}:old`, vi.fn())
    }
    let visits = 0
    for (const worker of resume['held'].values()) {
      const inPlace = worker.inPlace
      Object.defineProperty(worker, 'inPlace', {
        get: () => {
          visits++
          return inPlace
        }
      })
    }
    const get = vi.spyOn(resume['held'], 'get')
    resume.skipContinueForHeldPane(workers[0]!.paneKey)
    expect(visits + get.mock.calls.length).toBe(1)
    expect(resume['held'].get(workers[0]!.dispatchId)?.skipContinue).toBe(true)
  })

  for (const count of [100, 1000]) {
    it(`admits ${count} replacement holds linearly and avoids scanning unrelated holders on session notifications`, async () => {
      const workers = seedWorkers(count)
      const paneSessions = vi.fn((): readonly string[] => [])
      const handleForPane = vi.fn((paneKey: string) => `term_new_${paneKey}`)
      const timers: (() => void)[] = []
      const resume = restartResume(paneSessions, handleForPane, timers)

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

  for (const count of [100, 1000]) {
    it(`takes a process exit from its own ${count}-hold set without visiting unrelated holders`, () => {
      const workers = seedWorkers(count)
      const resume = restartResume(
        () => [],
        () => null,
        []
      )
      for (const [index, w] of workers.entries()) {
        resume.holdAcrossPaneRestart(w.dispatchId, w.paneKey, `pty-${index}:old`, vi.fn())
      }
      expect(workers.every((w) => resume.isHeld(w.dispatchId))).toBe(true)
      // A second restart of one pane before its agent came back also owns its stopped process.
      resume.releaseReplacedPane(workers[0]!.paneKey, workers[0]!.sessionId)
      resume.holdAcrossPaneRestart(
        workers[0]!.dispatchId,
        workers[0]!.paneKey,
        'pty-0:second',
        vi.fn()
      )
      const heldGet = vi.spyOn(resume['held'], 'get')

      expect(resume.takeLostProcessExit('pty-unrelated:old', vi.fn())).toBe(false)
      expect(heldGet).not.toHaveBeenCalled()
      expect(resume.takeLostProcessExit(`pty-${count - 1}:old`, vi.fn())).toBe(true)
      expect(resume.takeLostProcessExit('pty-0:second', vi.fn())).toBe(true)
      expect(resume.takeLostProcessExit('pty-0:old', vi.fn())).toBe(true)
      expect(heldGet).toHaveBeenCalledTimes(3)

      // A released hold leaves no process behind for a later exit to find.
      resume.forget(workers[0]!.dispatchId)
      heldGet.mockClear()
      expect(resume.takeLostProcessExit('pty-0:second', vi.fn())).toBe(false)
      expect(resume.takeLostProcessExit('pty-0:old', vi.fn())).toBe(false)
      expect(heldGet).not.toHaveBeenCalled()
    })
  }
})
