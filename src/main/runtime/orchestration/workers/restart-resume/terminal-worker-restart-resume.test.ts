import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import { TerminalWorkerRestartResume } from './terminal-worker-restart-resume'
import { TerminalWorkerRestartOffers } from './terminal-worker-restart-offers'

let db: OrchestrationDb | undefined
afterEach(() => db?.close())

/** A worker a restart took; `index` adds another to the same database. */
function lostWorker(presence: 'working' | 'resting' | 'prompt', index = 0): string {
  if (index === 0) {
    db = new OrchestrationDb(':memory:')
  }
  const d = db!
  const suffix = index === 0 ? '' : String(index)
  const run = d.runs.createRun({
    objective: 'reboot',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: 'tab_c:leaf_c'
  })
  const task = d.tasks.createTask({ spec: 'keep working', runId: run.id })
  const { dispatch } = d.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: Number.MAX_SAFE_INTEGER,
    taskId: task.id,
    startOptions: { topology: 'current', agent: 'codex' }
  })
  d.workerAuthority.prepareStartingWorkerAuthority({
    dispatchId: dispatch.id,
    handle: `term_lost${suffix}`,
    paneKey: `tab_lost:leaf_lost${suffix}`,
    processIncarnation: 'pty-lost:11111111-1111-4111-8111-111111111111',
    worktreeId: 'repo::/tmp/repo',
    setupState: 'not_applicable',
    effects: [],
    terminalOwnership: 'created'
  })
  d.workerDispatches.markWorkerDispatchReady(dispatch.id)
  d.db
    .prepare('UPDATE worker_terminal_resources SET resume_session = ? WHERE owner_dispatch_id = ?')
    .run(
      JSON.stringify({
        agent: 'codex',
        providerSession: { key: 'session_id', id: 'thread-1' },
        connectionId: null
      }),
      dispatch.id
    )
  d.db
    .prepare('INSERT INTO worker_presence (dispatch_id, presence, generation) VALUES (?, ?, 1)')
    .run(dispatch.id, presence)
  return dispatch.id
}

function owner(
  overrides: {
    reopen?: () => Promise<{ handle: string } | null>
    startPane?: (worktreeId: string, paneKey: string) => Promise<boolean>
    handleForPane?: () => string | null
    sendPrompt?: () => Promise<boolean | { withheldFor: 'terminal-input' }>
    reportResting?: () => Promise<void>
    waitForAgentReady?: () => Promise<boolean>
    closeTerminal?: () => Promise<undefined>
    decideHeldRest?: (dispatchId: string) => void
    offersChanged?: () => void
    resumeWorkOnRestart?: boolean | (() => boolean)
    paneConversation?: 'own' | 'other' | 'unknown'
    livePane?: () => string
    paneSessions?: (key: string) => string[]
    setTimer?: (run: () => void, delayMs: number) => { cancel: () => void }
    homeAnswer?: () => Promise<{ verdict: 'go' | 'superseded'; settle: () => void }>
    stopAgent?: (handle: string) => Promise<boolean>
  } = {}
) {
  const sendPrompt = vi.fn(overrides.sendPrompt ?? (async () => true))
  const resume = new TerminalWorkerRestartResume({
    getDb: () => db ?? null,
    resumeWorkOnRestart: () =>
      typeof overrides.resumeWorkOnRestart === 'function'
        ? overrides.resumeWorkOnRestart()
        : (overrides.resumeWorkOnRestart ?? true),
    reopen: overrides.reopen ?? (async () => ({ handle: 'term_resumed' })),
    startPane: overrides.startPane ?? (async () => true),
    closeTerminal: overrides.closeTerminal ?? (async () => undefined),
    reportResting: overrides.reportResting ?? (async () => undefined),
    reportContinueWithheld: async () => undefined,
    decideHeldRest: overrides.decideHeldRest ?? (() => {}),
    offersChanged: overrides.offersChanged ?? (() => {}),
    terminalAuthority: () => ({
      paneKey: overrides.livePane?.() ?? 'tab_new:leaf_new',
      processIncarnation: 'pty-new:22222222-2222-4222-8222-222222222222'
    }),
    handleForPane: overrides.handleForPane ?? (() => 'term_resumed'),
    paneConversation: () => overrides.paneConversation ?? 'unknown',
    paneSessions: overrides.paneSessions ?? (() => []),
    waitForAgentReady: overrides.waitForAgentReady ?? (async () => true),
    sendPrompt,
    setTimer: overrides.setTimer ?? (() => ({ cancel: () => {} })),
    ...(overrides.homeAnswer ? { homeAnswer: overrides.homeAnswer } : {}),
    ...(overrides.stopAgent ? { stopAgent: overrides.stopAgent } : {})
  })
  return { resume, sendPrompt }
}

describe('TerminalWorkerRestartResume', () => {
  it('never resumes work its home moved on while this host was gone', async () => {
    const dispatchId = lostWorker('working')
    const reopen = vi.fn(async () => ({ handle: 'term_resumed' }))
    const fail = vi.fn()
    const settle = vi.fn()
    const { resume } = owner({
      reopen,
      homeAnswer: async () => ({ verdict: 'superseded', settle })
    })
    expect(resume.holdForReopen(dispatchId, fail)).toBe(true)
    resume.settleStartup()
    await vi.waitFor(() => expect(fail).toHaveBeenCalledTimes(1))
    expect(reopen).not.toHaveBeenCalled()
    expect(settle).toHaveBeenCalledTimes(1)
  })

  it('stops an agent its own pane restored when the home moved the work on', async () => {
    const dispatchId = lostWorker('working')
    const stopAgent = vi.fn(async () => true)
    const fail = vi.fn()
    const settle = vi.fn()
    const { resume, sendPrompt } = owner({
      stopAgent,
      homeAnswer: async () => ({ verdict: 'superseded', settle })
    })
    resume.holdInPlace(dispatchId, 'tab_lost:leaf_lost', 'pty-lost:old', fail)
    resume.observePaneAgents([{ paneKey: 'tab_lost:leaf_lost', sessionId: 'thread-1' }])
    await vi.waitFor(() => expect(fail).toHaveBeenCalledTimes(1))
    expect(stopAgent).toHaveBeenCalledWith('term_resumed')
    expect(db!.dispatches.getDispatchContextById(dispatchId)?.assignee_handle).not.toBe(
      'term_resumed'
    )
    expect(sendPrompt).not.toHaveBeenCalled()
    expect(settle).toHaveBeenCalledTimes(1)
  })

  it('resumes work its home lets go on, then releases the hold', async () => {
    const dispatchId = lostWorker('resting')
    const reopen = vi.fn(async () => ({ handle: 'term_resumed' }))
    const settle = vi.fn()
    const { resume } = owner({ reopen, homeAnswer: async () => ({ verdict: 'go', settle }) })
    expect(resume.holdForReopen(dispatchId, vi.fn())).toBe(true)
    resume.settleStartup()
    await vi.waitFor(() => expect(settle).toHaveBeenCalledTimes(1))
    expect(reopen).toHaveBeenCalledTimes(1)
  })

  it('does not ask a resumed worker to continue once its coordinator stopped it', async () => {
    const dispatchId = lostWorker('working')
    let stop = (): void => {}
    const { resume, sendPrompt } = owner({
      waitForAgentReady: () =>
        new Promise((resolve) => {
          stop = () => {
            db!.db
              .prepare("UPDATE worker_dispatches SET state = 'stopping' WHERE dispatch_id = ?")
              .run(dispatchId)
            resolve(true)
          }
        })
    })
    resume.holdInPlace(dispatchId, 'tab_lost:leaf_lost', 'pty-lost:old', vi.fn())
    resume.observePaneAgents([{ paneKey: 'tab_lost:leaf_lost', sessionId: 'thread-1' }])
    await vi.waitFor(() =>
      expect(db!.dispatches.getDispatchContextById(dispatchId)?.assignee_handle).toBe(
        'term_resumed'
      )
    )
    stop()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(sendPrompt).not.toHaveBeenCalled()
  })

  it('never resumes a Dispatch its coordinator stopped', () => {
    const dispatchId = lostWorker('working')
    db!.db
      .prepare("UPDATE worker_dispatches SET state = 'stopping' WHERE dispatch_id = ?")
      .run(dispatchId)
    expect(owner().resume.holdForReopen(dispatchId, vi.fn())).toBe(false)
  })

  it('binds a pane started again in place only to the worker’s own conversation', async () => {
    const dispatchId = lostWorker('resting')
    const reopen = vi.fn(async () => ({ handle: 'term_reopened' }))
    const { resume } = owner({ reopen })
    expect(resume.holdInPlace(dispatchId, 'tab_lost:leaf_lost', 'pty-lost:old', vi.fn())).toBe(true)
    // A later recovery pass must not open the conversation a second time beside the pane.
    resume.settleStartup()
    expect(resume.holdForReopen(dispatchId, vi.fn())).toBe(true)
    resume.observePaneAgents([{ paneKey: 'tab_lost:leaf_lost', sessionId: 'another-agent' }])
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(db!.dispatches.getDispatchContextById(dispatchId)?.assignee_handle).toBe('term_lost')
    resume.observePaneAgents([{ paneKey: 'tab_lost:leaf_lost', sessionId: 'thread-1' }])
    await vi.waitFor(() =>
      expect(db!.dispatches.getDispatchContextById(dispatchId)?.assignee_handle).toBe(
        'term_resumed'
      )
    )
    expect(reopen).not.toHaveBeenCalled()
  })

  it('starts the panes of a crashed terminal host three at a time, and none of a worker stopped in the queue', async () => {
    const dispatchIds = [0, 1, 2, 3, 4].map((index) => lostWorker('resting', index))
    const starts: string[] = []
    const finish: (() => void)[] = []
    const { resume } = owner({
      startPane: (_worktreeId, paneKey) => {
        starts.push(paneKey)
        return new Promise((resolve) => finish.push(() => resolve(true)))
      }
    })
    const fail = vi.fn()
    dispatchIds.forEach((id, index) =>
      resume.restartInPlace(id, `tab_lost:leaf_${index}`, 'pty-lost:old', fail)
    )
    await new Promise((resolve) => setImmediate(resolve))
    expect(starts).toEqual(['tab_lost:leaf_0', 'tab_lost:leaf_1', 'tab_lost:leaf_2'])

    db!.db
      .prepare("UPDATE worker_dispatches SET state = 'stopping' WHERE dispatch_id = ?")
      .run(dispatchIds[3])
    finish[0]()
    await vi.waitFor(() => expect(starts).toHaveLength(4))
    expect(starts[3]).toBe('tab_lost:leaf_4')
    expect(fail).toHaveBeenCalledOnce()
    finish.forEach((done) => done())
  })

  it('answers a repeat Resume with the first one’s outcome while its conversation reopens', async () => {
    const dispatchId = lostWorker('resting')
    let answer: (terminal: null) => void = () => {}
    const reopen = vi.fn(() => new Promise<null>((resolve) => (answer = resolve)))
    const { resume } = owner({ reopen, resumeWorkOnRestart: false })
    resume.holdForReopen(dispatchId, vi.fn())
    const first = resume.resumeOffered(dispatchId, vi.fn())
    const repeated = resume.resumeOffered(dispatchId, vi.fn())
    await vi.waitFor(() => expect(reopen).toHaveBeenCalledTimes(1))
    answer(null)
    expect(await first).toBe(false)
    expect(await repeated).toBe(false)
  })

  it('never binds a worker a person dismissed while its pane was starting again', async () => {
    const dispatchId = lostWorker('working')
    const { resume } = owner({ resumeWorkOnRestart: false })
    const offers = new TerminalWorkerRestartOffers({ getDb: () => db!, resume, failLost: vi.fn() })
    resume.holdInPlace(dispatchId, 'tab_lost:leaf_lost', 'pty-lost:old', vi.fn())
    expect(offers.dismiss([dispatchId])).toBe(1)
    resume.observePaneAgents([{ paneKey: 'tab_lost:leaf_lost', sessionId: 'thread-1' }])
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(db!.dispatches.getDispatchContextById(dispatchId)?.assignee_handle).toBe('term_lost')
  })

  it("reports a held worker with its lost process's exit, and no other process's", () => {
    const dispatchId = lostWorker('working')
    const { resume } = owner()
    const failAtStop = vi.fn()
    resume.holdAcrossPaneRestart(dispatchId, 'tab_lost:leaf_lost', 'pty-lost:old', failAtStop)
    const failAtExit = vi.fn()

    expect(resume.takeLostProcessExit('pty-new:new', vi.fn())).toBe(false)
    expect(resume.takeLostProcessExit('pty-lost:old', failAtExit)).toBe(true)
    resume.releaseReplacedPane('tab_lost:leaf_lost', null)
    expect(failAtExit).toHaveBeenCalledTimes(1)
    expect(failAtStop).not.toHaveBeenCalled()
  })

  it('keeps holding a worker restarted again before its agent came back, across both stopped processes', () => {
    const dispatchId = lostWorker('working')
    const { resume } = owner()
    const failSecond = vi.fn()
    resume.holdAcrossPaneRestart(dispatchId, 'tab_lost:leaf_lost', 'pty-lost:old', vi.fn())
    resume.releaseReplacedPane('tab_lost:leaf_lost', 'thread-1')
    resume.holdAcrossPaneRestart(dispatchId, 'tab_lost:leaf_lost', 'pty-lost:second', failSecond)

    // Each stopped process's exit is the hold's, not a lost worker.
    expect(resume.takeLostProcessExit('pty-lost:old', vi.fn())).toBe(true)
    const failAtExit = vi.fn()
    expect(resume.takeLostProcessExit('pty-lost:second', failAtExit)).toBe(true)
    // The second restart's start decides again.
    resume.releaseReplacedPane('tab_lost:leaf_lost', null)
    expect(resume.isHeld(dispatchId)).toBe(false)
    expect(failAtExit).toHaveBeenCalledTimes(1)
    expect(failSecond).not.toHaveBeenCalled()
  })
})
