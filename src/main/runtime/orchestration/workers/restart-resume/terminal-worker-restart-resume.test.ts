import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AGENT_SESSION_RESTART_WORK_CONTINUATION_MESSAGE,
  isRestartContinuationMessage
} from '#shared/agent-session/lifecycle/stopping/agent-session-restart-continuation'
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
    sendPrompt?: (
      handle: string,
      prompt: string,
      operationId: string,
      onSubmitted: () => void
    ) => Promise<boolean | { withheldFor: 'terminal-input' }>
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
  } = {}
) {
  const sendPrompt = vi.fn(
    overrides.sendPrompt ??
      (async (_handle: string, _prompt: string, _operationId: string, onSubmitted: () => void) => {
        onSubmitted()
        return true
      })
  )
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
    setTimer: overrides.setTimer ?? (() => ({ cancel: () => {} }))
  })
  return { resume, sendPrompt }
}

describe('TerminalWorkerRestartResume', () => {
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

  const ORCA_RESTARTED_PROMPT =
    "Orca restarted, so your previous reply was cut off partway through. Before continuing, check whether your most recent action completed — don't repeat it if it did. Then carry on."
  const TERMINAL_RESTARTED_PROMPT =
    "Your terminal was restarted, so your previous reply was cut off partway through. Before continuing, check whether your most recent action completed — don't repeat it if it did. Then carry on."

  it.each([
    {
      name: 'host crash',
      expected: TERMINAL_RESTARTED_PROMPT,
      run: async (dispatchId: string) => {
        const ctx = owner()
        ctx.resume.restartInPlace(dispatchId, 'tab_lost:leaf_lost', 'pty-lost:old', vi.fn())
        ctx.resume.observePaneAgents([{ paneKey: 'tab_lost:leaf_lost', sessionId: 'thread-1' }])
        return ctx.sendPrompt
      }
    },
    {
      name: 'replaced pane',
      expected: TERMINAL_RESTARTED_PROMPT,
      run: async (dispatchId: string) => {
        const ctx = owner()
        ctx.resume.holdInPlace(dispatchId, 'tab_lost:leaf_lost', 'pty-lost:old', vi.fn(), {
          replaced: true
        })
        ctx.resume.observePaneAgents([{ paneKey: 'tab_lost:leaf_lost', sessionId: 'thread-1' }])
        return ctx.sendPrompt
      }
    },
    {
      name: 'missing pane seen this run',
      expected: TERMINAL_RESTARTED_PROMPT,
      run: async (dispatchId: string) => {
        const ctx = owner()
        ctx.resume.holdInPlace(dispatchId, 'tab_lost:leaf_lost', 'pty-lost:old', vi.fn(), {
          lostThisRun: true
        })
        ctx.resume.observePaneAgents([{ paneKey: 'tab_lost:leaf_lost', sessionId: 'thread-1' }])
        return ctx.sendPrompt
      }
    },
    {
      name: 'Resume on an offer from a missing pane seen this run',
      expected: TERMINAL_RESTARTED_PROMPT,
      run: async (dispatchId: string) => {
        let expire: (() => void) | undefined
        const ctx = owner({
          resumeWorkOnRestart: false,
          setTimer: (fn) => {
            expire = fn
            return { cancel: () => {} }
          }
        })
        ctx.resume.holdInPlace(dispatchId, 'tab_lost:leaf_lost', 'pty-lost:old', vi.fn(), {
          lostThisRun: true
        })
        expire?.()
        expect(await ctx.resume.resumeOffered(dispatchId, vi.fn())).toBe(true)
        return ctx.sendPrompt
      }
    },
    {
      name: 'Resume on an offer whose pane was restarted meanwhile',
      expected: TERMINAL_RESTARTED_PROMPT,
      run: async (dispatchId: string) => {
        const ctx = owner({ resumeWorkOnRestart: false, paneConversation: 'own' })
        const agent = [{ paneKey: 'tab_lost:leaf_lost', sessionId: 'thread-1' }]
        ctx.resume.holdInPlace(dispatchId, 'tab_lost:leaf_lost', 'pty-lost:old', vi.fn(), {
          lostThisRun: true
        })
        ctx.resume.observePaneAgents(agent)
        ctx.resume.holdAcrossPaneRestart(dispatchId, 'tab_lost:leaf_lost', 'pty-mid:mid', vi.fn())
        ctx.resume.observePaneAgents(agent)
        await vi.waitFor(() => expect(ctx.sendPrompt).toHaveBeenCalledTimes(1))
        ctx.sendPrompt.mockClear()
        expect(await ctx.resume.resumeOffered(dispatchId, vi.fn())).toBe(true)
        return ctx.sendPrompt
      }
    },
    {
      name: 'startup sweep',
      expected: ORCA_RESTARTED_PROMPT,
      run: async (dispatchId: string) => {
        const ctx = owner()
        ctx.resume.holdForReopen(dispatchId, vi.fn())
        ctx.resume.settleStartup()
        return ctx.sendPrompt
      }
    },
    {
      name: 'missing pane not seen this run',
      expected: ORCA_RESTARTED_PROMPT,
      run: async (dispatchId: string) => {
        const ctx = owner()
        ctx.resume.holdInPlace(dispatchId, 'tab_lost:leaf_lost', 'pty-lost:old', vi.fn(), {
          lostThisRun: false
        })
        ctx.resume.observePaneAgents([{ paneKey: 'tab_lost:leaf_lost', sessionId: 'thread-1' }])
        return ctx.sendPrompt
      }
    },
    {
      name: 'Resume on a restart offer whose pane restart did not land',
      expected: ORCA_RESTARTED_PROMPT,
      run: async (dispatchId: string) => {
        const ctx = owner({ resumeWorkOnRestart: false })
        ctx.resume.holdForReopen(dispatchId, vi.fn())
        ctx.resume.holdAcrossPaneRestart(
          dispatchId,
          'tab_lost:leaf_lost',
          'pty-lost:old',
          vi.fn()
        )?.()
        expect(await ctx.resume.resumeOffered(dispatchId, vi.fn())).toBe(true)
        return ctx.sendPrompt
      }
    },
    {
      name: 'each pane restart while a restart offer is open',
      expected: TERMINAL_RESTARTED_PROMPT,
      run: async (dispatchId: string) => {
        const ctx = owner({ resumeWorkOnRestart: false })
        ctx.resume.holdForReopen(dispatchId, vi.fn())
        for (const [index, stopped] of ['pty-a:a', 'pty-b:b'].entries()) {
          ctx.resume.holdAcrossPaneRestart(dispatchId, 'tab_lost:leaf_lost', stopped, vi.fn())
          ctx.resume.observePaneAgents([{ paneKey: 'tab_lost:leaf_lost', sessionId: 'thread-1' }])
          await vi.waitFor(() => expect(ctx.sendPrompt).toHaveBeenCalledTimes(index + 1))
          await new Promise((resolve) => setImmediate(resolve))
        }
        // Told of the Orca restart once; the second stop was the pane's own.
        expect(ctx.sendPrompt.mock.calls.map((call: unknown[]) => call[1])).toEqual([
          ORCA_RESTARTED_PROMPT,
          TERMINAL_RESTARTED_PROMPT
        ])
        return ctx.sendPrompt
      }
    },
    {
      name: 'a second loss while a restart offer is open',
      expected: ORCA_RESTARTED_PROMPT,
      run: async (dispatchId: string) => {
        const ctx = owner({ resumeWorkOnRestart: false })
        ctx.resume.holdForReopen(dispatchId, vi.fn())
        ctx.resume.holdForReopen(dispatchId, vi.fn(), { lostThisRun: true })
        expect(await ctx.resume.resumeOffered(dispatchId, vi.fn())).toBe(true)
        return ctx.sendPrompt
      }
    },
    {
      name: 'a pane restart before the resumed agent was told',
      expected: ORCA_RESTARTED_PROMPT,
      run: async (dispatchId: string) => {
        let isReady = false
        const ctx = owner({ waitForAgentReady: async () => isReady })
        const agent = [{ paneKey: 'tab_lost:leaf_lost', sessionId: 'thread-1' }]
        ctx.resume.holdInPlace(dispatchId, 'tab_lost:leaf_lost', 'pty-lost:old', vi.fn())
        ctx.resume.observePaneAgents(agent)
        await vi.waitFor(() => expect(ctx.resume.isHeld(dispatchId)).toBe(false))
        // One restart whose stop never lands, then one that does.
        ctx.resume.holdAcrossPaneRestart(
          dispatchId,
          'tab_lost:leaf_lost',
          'pty-mid:mid',
          vi.fn()
        )?.()
        isReady = true
        ctx.resume.holdAcrossPaneRestart(dispatchId, 'tab_lost:leaf_lost', 'pty-mid:mid', vi.fn())
        ctx.resume.observePaneAgents(agent)
        return ctx.sendPrompt
      }
    },
    {
      name: 'a third loss after the first continue gave up while the second still waits',
      expected: ORCA_RESTARTED_PROMPT,
      run: async (dispatchId: string) => {
        const waits: PromiseWithResolvers<boolean>[] = []
        const ctx = owner({
          waitForAgentReady: () => {
            const wait = Promise.withResolvers<boolean>()
            waits.push(wait)
            return wait.promise
          }
        })
        const agent = [{ paneKey: 'tab_lost:leaf_lost', sessionId: 'thread-1' }]
        ctx.resume.holdInPlace(dispatchId, 'tab_lost:leaf_lost', 'pty-lost:old', vi.fn())
        ctx.resume.observePaneAgents(agent)
        await vi.waitFor(() => expect(waits).toHaveLength(1))
        ctx.resume.holdAcrossPaneRestart(dispatchId, 'tab_lost:leaf_lost', 'pty-a:a', vi.fn())
        ctx.resume.observePaneAgents(agent)
        await vi.waitFor(() => expect(waits).toHaveLength(2))
        waits[0].reject(new Error('terminal_gone'))
        await new Promise((resolve) => setImmediate(resolve))
        ctx.resume.holdAcrossPaneRestart(dispatchId, 'tab_lost:leaf_lost', 'pty-b:b', vi.fn())
        ctx.resume.observePaneAgents(agent)
        await vi.waitFor(() => expect(waits).toHaveLength(3))
        waits[2].resolve(true)
        return ctx.sendPrompt
      }
    },
    {
      name: 'a pane restart while the first prompt is not typed yet',
      expected: ORCA_RESTARTED_PROMPT,
      run: async (dispatchId: string) => {
        const ctx = owner({ sendPrompt: () => new Promise(() => {}) })
        const agent = [{ paneKey: 'tab_lost:leaf_lost', sessionId: 'thread-1' }]
        ctx.resume.holdInPlace(dispatchId, 'tab_lost:leaf_lost', 'pty-lost:old', vi.fn())
        ctx.resume.observePaneAgents(agent)
        await vi.waitFor(() => expect(ctx.sendPrompt).toHaveBeenCalledTimes(1))
        ctx.sendPrompt.mockClear()
        ctx.resume.holdAcrossPaneRestart(dispatchId, 'tab_lost:leaf_lost', 'pty-mid:mid', vi.fn())
        ctx.resume.observePaneAgents(agent)
        return ctx.sendPrompt
      }
    },
    {
      name: 'a pane restart before the Resume of an earlier run’s offer was told',
      expected: ORCA_RESTARTED_PROMPT,
      run: async (dispatchId: string) => {
        owner({ resumeWorkOnRestart: false }).resume.holdForReopen(dispatchId, vi.fn())
        const ctx = owner({
          resumeWorkOnRestart: false,
          sendPrompt: () => new Promise(() => {})
        })
        void ctx.resume.resumeOffered(dispatchId, vi.fn())
        await vi.waitFor(() => expect(ctx.sendPrompt).toHaveBeenCalledTimes(1))
        ctx.sendPrompt.mockClear()
        ctx.resume.holdAcrossPaneRestart(dispatchId, 'tab_lost:leaf_lost', 'pty-mid:mid', vi.fn())
        ctx.resume.observePaneAgents([{ paneKey: 'tab_lost:leaf_lost', sessionId: 'thread-1' }])
        return ctx.sendPrompt
      }
    },
    {
      name: 'a pane restart while the first prompt is still being confirmed',
      expected: TERMINAL_RESTARTED_PROMPT,
      run: async (dispatchId: string) => {
        const ctx = owner({
          sendPrompt: (_handle, _prompt, _operationId, onSubmitted) => {
            onSubmitted()
            return new Promise(() => {})
          }
        })
        const agent = [{ paneKey: 'tab_lost:leaf_lost', sessionId: 'thread-1' }]
        ctx.resume.holdInPlace(dispatchId, 'tab_lost:leaf_lost', 'pty-lost:old', vi.fn())
        ctx.resume.observePaneAgents(agent)
        await vi.waitFor(() => expect(ctx.sendPrompt).toHaveBeenCalledTimes(1))
        ctx.sendPrompt.mockClear()
        ctx.resume.holdAcrossPaneRestart(dispatchId, 'tab_lost:leaf_lost', 'pty-mid:mid', vi.fn())
        ctx.resume.observePaneAgents(agent)
        return ctx.sendPrompt
      }
    },
    {
      name: 'a pane restart once an earlier restart was told',
      expected: TERMINAL_RESTARTED_PROMPT,
      run: async (dispatchId: string) => {
        const ctx = owner()
        const agent = [{ paneKey: 'tab_lost:leaf_lost', sessionId: 'thread-1' }]
        ctx.resume.holdInPlace(dispatchId, 'tab_lost:leaf_lost', 'pty-lost:old', vi.fn())
        ctx.resume.observePaneAgents(agent)
        await vi.waitFor(() => expect(ctx.sendPrompt).toHaveBeenCalledTimes(1))
        await new Promise((resolve) => setImmediate(resolve))
        ctx.sendPrompt.mockClear()
        ctx.resume.holdAcrossPaneRestart(dispatchId, 'tab_lost:leaf_lost', 'pty-mid:mid', vi.fn())
        ctx.resume.observePaneAgents(agent)
        return ctx.sendPrompt
      }
    },
    {
      name: 'Resume on an offer from an earlier run',
      expected: ORCA_RESTARTED_PROMPT,
      run: async (dispatchId: string) => {
        owner({ resumeWorkOnRestart: false }).resume.holdForReopen(dispatchId, vi.fn())
        const nextRun = owner({ resumeWorkOnRestart: false })
        expect(await nextRun.resume.resumeOffered(dispatchId, vi.fn())).toBe(true)
        return nextRun.sendPrompt
      }
    }
  ])('sends the true restart wording after $name', async ({ expected, run }) => {
    const dispatchId = lostWorker('working')
    const sendPrompt = await run(dispatchId)
    await vi.waitFor(() =>
      expect(sendPrompt).toHaveBeenCalledWith(
        expect.any(String),
        expected,
        `${dispatchId}:restart-continue`,
        expect.any(Function)
      )
    )
    for (const text of [expected, AGENT_SESSION_RESTART_WORK_CONTINUATION_MESSAGE]) {
      expect(isRestartContinuationMessage(text)).toBe(true)
      expect(isRestartContinuationMessage(text.slice(0, 200))).toBe(true)
    }
    // A person's own words about a restart are not Orca's prompt.
    expect(
      isRestartContinuationMessage('Your terminal was restarted, so run the tests again.')
    ).toBe(false)
  })
})
