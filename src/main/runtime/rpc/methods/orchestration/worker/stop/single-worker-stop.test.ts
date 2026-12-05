import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import type { RuntimeTerminalShow } from '../../../../../../../shared/terminal/runtime/runtime-terminal-contracts'
import { stopSingleWorker } from './single-worker-stop'

const HANDLE = 'term_owned'
const PANE_KEY = 'tab_owned:leaf'
const INCARNATION = 'pty-live:11111111-1111-4111-8111-111111111111'

describe('a worker terminal that changed hands while its stop inspected it', () => {
  let db: OrchestrationDb
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these paths read only the stubbed members.
  const runtime = {} as unknown as OrcaRuntimeService
  const closeTerminal = vi.fn(async (handle: string) => ({
    handle,
    tabId: 'tab_owned',
    ptyKilled: true
  }))

  beforeEach(() => {
    db = new OrchestrationDb(':memory:')
    closeTerminal.mockClear()
    runtime.getOrchestrationDb = () => db
    runtime.getRuntimeId = () => 'test-runtime'
    runtime.notifyMessageArrived = () => undefined
    runtime.closeTerminal = closeTerminal
    runtime.getTerminalPaneKey = () => PANE_KEY
    runtime.getTerminalProcessIncarnation = () => INCARNATION
    runtime.getTerminalLivenessVerdict = () => ({ status: 'live' as const, ptyIds: ['pty-1'] })
    runtime.ensureStructuredAgentSessionHost = async () => undefined
  })

  afterEach(() => db.close())

  /** A worker that owns its terminal, and the Dispatch that would take it over. */
  function ownedWorker(): { dispatchId: string; nextDispatchId: string } {
    const run = db.createRun({
      objective: 'stop a worker whose terminal moves on',
      coordinatorHandle: null,
      coordinatorPaneKey: null
    })
    const task = db.createTask({ runId: run.id, spec: 'work' })
    const { dispatch } = db.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskId: task.id,
      startOptions: {}
    })
    db.prepareStartingWorkerAuthority({
      dispatchId: dispatch.id,
      handle: HANDLE,
      paneKey: PANE_KEY,
      processIncarnation: INCARNATION,
      worktreeId: 'folder-owned',
      setupState: 'not_applicable',
      effects: [],
      terminalOwnership: 'created'
    })
    db.markWorkerDispatchReady(dispatch.id)
    const nextTask = db.createTask({ runId: run.id, spec: 'the next work' })
    const { dispatch: next } = db.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskId: nextTask.id,
      startOptions: {}
    })
    return { dispatchId: dispatch.id, nextDispatchId: next.id }
  }

  it('returns the settled state when another Dispatch takes the terminal during inspection', async () => {
    const { dispatchId, nextDispatchId } = ownedWorker()
    runtime.showTerminal = async () => {
      db.settleWorkerStop(dispatchId, false)
      db.prepareStartingWorkerAuthority({
        dispatchId: nextDispatchId,
        handle: HANDLE,
        paneKey: PANE_KEY,
        processIncarnation: INCARNATION,
        worktreeId: 'folder-owned',
        setupState: 'not_applicable',
        effects: [],
        terminalOwnership: 'external'
      })
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: inspection reads only agentWait from this terminal.
      return {} as RuntimeTerminalShow
    }

    const receipt = await stopSingleWorker(runtime, dispatchId, undefined)

    expect(receipt).toMatchObject({ state: 'abandoned', processAction: 'none' })
    expect(closeTerminal).not.toHaveBeenCalled()
    expect(db.getWorkerTerminalResourceByOwner(nextDispatchId)?.ownership_state).toBe('owned')
  })

  it('closes no terminal another Dispatch owns by then', async () => {
    const { dispatchId, nextDispatchId } = ownedWorker()
    const resource = db.getWorkerTerminalResourceByOwner(dispatchId)
    if (!resource) {
      throw new Error('the worker owns no terminal')
    }
    expect(resource.ownership_state).toBe('owned')
    // The terminal changes hands while the stop awaits the inspection.
    runtime.showTerminal = async (handle: string): Promise<RuntimeTerminalShow> => {
      db.transferWorkerTerminalResourceStatement({
        resourceId: resource.id,
        toDispatchId: nextDispatchId,
        terminalHandle: HANDLE,
        paneKey: PANE_KEY,
        processIncarnation: INCARNATION,
        hostScope: null
      })
      return {
        handle,
        ptyId: 'pty-1',
        worktreeId: 'folder-owned',
        worktreePath: '/tmp/owned',
        branch: 'main',
        tabId: 'tab_owned',
        leafId: 'leaf',
        title: null,
        connected: true,
        writable: true,
        lastOutputAt: null,
        preview: '',
        paneRuntimeId: 1,
        rendererGraphEpoch: 1
      }
    }

    const receipt = await stopSingleWorker(runtime, dispatchId, undefined)

    expect(closeTerminal).not.toHaveBeenCalled()
    expect(receipt.processAction).toBe('none')
    expect(receipt.lastError).toContain('no terminal was closed')
    expect(db.getWorkerTerminalResourceByOwner(nextDispatchId)?.ownership_state).toBe('owned')
  })
})
