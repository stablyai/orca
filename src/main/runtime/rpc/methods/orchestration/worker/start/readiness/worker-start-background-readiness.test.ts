import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeTerminalPromptDelivery } from '#shared/terminal/runtime/runtime-terminal-send-contract'
import { observeWorkerTurnStart } from './worker-start-turn-observation'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import { OrchestrationDb } from '../../../../../../orchestration/db/orchestration-db'
import '../../../../../../orchestration/db/contract-constants'
import '../../../../../../orchestration/db/messages/mailbox-routing-page'
import '../../../../../../orchestration/db/dispatch-row-writer'
import '../../../../../../orchestration/db/attempt-outcome-projection'
import {
  awaitWorkerAgentInBackground,
  type AwaitingWorkerStart
} from './worker-start-background-readiness'

vi.mock('../../../../../../orchestration/workers/turn-stops/awaiting-worker-start-report', () => ({
  reportBlockedWorkerStart: vi.fn(async () => {}),
  reportNeverReadyWorkerStart: vi.fn(),
  readWorkerStartScreen: vi.fn(async () => '')
}))
vi.mock('../../../../../../terminal/wait/launched-agent-composer-readiness', () => ({
  freshLaunchPtyId: () => null,
  waitForWorkerAgentReady: vi.fn(async () => ({ satisfied: true }))
}))

const cleanups: (() => void)[] = []
afterEach(() => {
  vi.useRealTimers()
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
})

const SETUP: AwaitingWorkerStart['setup'] = {
  requested: 'not_applicable',
  effective: 'not_applicable',
  source: 'none',
  hookFound: false,
  startupPolicy: 'start-immediately',
  state: 'not_applicable'
}

/** A pane showing a startup prompt: `cleared` says when it reads as gone; `repaint` draws once. */
function promptPane(cleared: () => boolean) {
  let repaint: (() => void) | undefined
  const runtime = {
    parts: {
      records: { getTerminalPtyIdForHandle: () => 'pty-1' },
      mail: { notifyMessageArrived: () => {} },
      output: {
        subscribeToTerminalData: (_pty: string, listener: () => void) => {
          repaint = listener
          return () => {}
        }
      },
      input: {
        waitForTerminal: (_handle: string, options: { condition: string }) =>
          options.condition === 'exit'
            ? new Promise(() => {})
            : Promise.resolve(
                cleared()
                  ? { satisfied: true }
                  : { satisfied: false, blockedReason: 'codex-trust-workspace' }
              )
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the wait reads only the terminal methods faked above.
  return { runtime: runtime as unknown as OrcaRuntimeService, repaint: () => repaint?.() }
}

/** A real Dispatch whose created terminal is in its custody, as placement leaves it. */
function startingDispatch(liveIncarnation?: string) {
  const directory = mkdtempSync(join(tmpdir(), 'orca-never-ready-'))
  const db = new OrchestrationDb(join(directory, 'orchestration.db'))
  cleanups.push(() => {
    db.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const runId = db.runs.createRun({
    objective: 'start',
    coordinatorHandle: null,
    coordinatorPaneKey: null
  }).id
  const task = db.tasks.createTask({ runId, spec: 'slow agent' })
  const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: Number.MAX_SAFE_INTEGER,
    taskId: task.id,
    startOptions: {}
  })
  const identity = {
    handle: 'term_1',
    paneKey: 'tab_1:leaf',
    processIncarnation: 'pty-live:22222222-2222-4222-8222-222222222222'
  }
  db.workerAuthority.recordCreatedWorkerTerminalCustody({
    dispatchId: dispatch.id,
    ...identity,
    worktreeId: 'wt-1'
  })
  const bindTerminal = () =>
    db.workerAuthority.prepareStartingWorkerAuthority({
      dispatchId: dispatch.id,
      ...identity,
      processIncarnation: liveIncarnation ?? identity.processIncarnation,
      worktreeId: 'wt-1',
      setupState: 'not_applicable',
      effects: [],
      terminalOwnership: 'created'
    })
  return { db, dispatchId: dispatch.id, identity, bindTerminal }
}

describe('a worker start waiting on a startup prompt', () => {
  /** Runs a start whose prompt never clears past its 10-minute deadline. */
  async function neverReady(liveIncarnation?: string) {
    vi.useFakeTimers()
    const started = startingDispatch(liveIncarnation)
    const { db, dispatchId, identity, bindTerminal } = started
    awaitWorkerAgentInBackground({
      runtime: promptPane(() => false).runtime,
      db,
      dispatchId,
      terminalHandle: identity.handle,
      readiness: { agent: 'codex', reusesTerminal: false },
      setup: SETUP,
      launchedAt: Date.now(),
      blockedReason: 'codex-trust-workspace',
      handOver: vi.fn(async () => {}),
      bindTerminal,
      fail: vi.fn(async () => {})
    })
    await vi.advanceTimersByTimeAsync(11 * 60_000)
    return started
  }

  it('never binds a process that replaced the one the start created', async () => {
    const replaced = 'pty-live:33333333-3333-4333-8333-333333333333'
    const { db, dispatchId, identity } = await neverReady(replaced)
    expect(db.workerDispatches.getWorkerDispatch(dispatchId)).toMatchObject({
      state: 'failed',
      agent_terminal_handle: null
    })
    expect(
      db.workerStops.isDispatchProcessCurrent({
        dispatchId,
        ...identity,
        processIncarnation: replaced
      })
    ).toBe(false)
  })
})

describe('Windows Muse worker brief observation', () => {
  const prompt: RuntimeTerminalPromptDelivery = {
    requestId: 'brief',
    stages: ['input_accepted'],
    observation: 'unsupported',
    provider: 'unsupported',
    processIncarnation: 'pty-live',
    generation: 1,
    baselineWorkingSequence: 0,
    submit: { pastedAt: 1, enteredAt: 2 }
  }

  function observe(promptDelivery: RuntimeTerminalPromptDelivery, requireBriefFetch = true) {
    const { db, dispatchId, identity } = startingDispatch()
    const input = { forgetTerminalAgentPromptRequest: () => {} }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: brief-only observation cannot read the terminal.
    const runtime = { parts: { input } } as unknown as OrcaRuntimeService
    const args = {
      runtime,
      db,
      dispatchId,
      terminalHandle: identity.handle,
      prompt: promptDelivery,
      requireBriefFetch,
      timeoutMs: 1000
    }
    return {
      result: observeWorkerTurnStart(args),
      fetchBrief: () => db.dispatchBriefs.recordDispatchBriefFetched(dispatchId)
    }
  }

  it('requires a brief fetch for a submitted Muse pointer and respects a withheld Enter', async () => {
    vi.useFakeTimers()
    const delayed = observe(prompt)
    const missing = observe(prompt)
    await vi.advanceTimersByTimeAsync(500)
    delayed.fetchBrief()
    delayed.fetchBrief()
    await expect(delayed.result).resolves.toMatchObject({
      verdict: 'observed',
      prompt: { stages: ['input_accepted', 'turn_started'] }
    })
    await vi.advanceTimersByTimeAsync(500)
    await expect(missing.result).resolves.toEqual({ verdict: 'unobserved', prompt })

    await expect(
      observe({ ...prompt, submit: { pastedAt: 1, withheldFor: 'agent-approval-prompt' } }).result
    ).resolves.toMatchObject({ verdict: 'unobserved' })
    await expect(observe(prompt, false).result).resolves.toEqual({
      verdict: 'unsupported',
      prompt
    })
  })
})
