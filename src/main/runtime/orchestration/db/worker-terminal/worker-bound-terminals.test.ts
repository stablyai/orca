import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import '../contract-constants'
import '../messages/mailbox-routing-page'
import '../dispatch-row-writer'
import '../attempt-outcome-projection'
import {
  createOrcaSessionId,
  type OrcaSessionId
} from '#shared/agent-session/identity/orca-session-address'
import { bindWorkerTerminal, keepPaneOpen, paneAutoCloseState } from './worker-bound-terminals'
import {
  closeStoppedWorkerTerminals,
  closeWorkerBoundTerminals
} from '../../../rpc/methods/orchestration/worker/release/worker-bound-terminal-close'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey
} from '../../terminal-authority/structured-sessions/structured-worker-identity'
import { structuredWorkerProcessIncarnation } from '../../terminal-authority/structured-sessions/structured-worker-incarnation'

describe('terminals bound to a worker', () => {
  let directory: string
  let db: OrchestrationDb
  let runId: string
  const botChat = createOrcaSessionId(randomUUID)
  // Setup terminals the runtime sees still running; empty after a restart.
  const runningSetups = new Set<string>()
  const setupTerminals = { isSetupTerminalRunning: (handle: string) => runningSetups.has(handle) }

  beforeEach(() => {
    runningSetups.clear()
    directory = mkdtempSync(join(tmpdir(), 'orca-worker-bound-terminals-'))
    db = new OrchestrationDb(join(directory, 'orchestration.db'))
    runId = db.runs.createRun({
      objective: 'bound',
      coordinatorHandle: null,
      coordinatorPaneKey: null
    }).id
  })
  afterEach(() => {
    db.close()
    rmSync(directory, { recursive: true, force: true })
  })

  function startWorker(
    creatorChat: OrcaSessionId,
    setupState = 'succeeded',
    creatorDispatchId?: string,
    chat = false
  ) {
    const task = db.tasks.createTask({ runId, spec: 'work' })
    const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'session', orcaSessionId: creatorChat },
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskId: task.id,
      startOptions: {},
      chatLineage: chat
    })
    if (creatorDispatchId) {
      db.db
        .prepare('UPDATE dispatch_contexts SET creator_dispatch_id = ? WHERE id = ?')
        .run(creatorDispatchId, dispatch.id)
    }
    // A chat worker runs as a structured session, not in a terminal.
    const session = createOrcaSessionId(randomUUID)
    const agentHandle = chat ? mintStructuredWorkerHandle() : `term_agent_${dispatch.id}`
    const agentPaneKey = chat
      ? mintStructuredWorkerPaneKey(session)
      : `tab_${dispatch.id}:leaf-agent-${dispatch.id}`
    db.workerAuthority.prepareStartingWorkerAuthority({
      dispatchId: dispatch.id,
      handle: agentHandle,
      paneKey: agentPaneKey,
      processIncarnation: chat
        ? structuredWorkerProcessIncarnation(session)
        : 'pty-live:22222222-2222-4222-8222-222222222222',
      worktreeId: 'repo::/worktrees/child',
      hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
      setupState,
      effects: [],
      terminalOwnership: 'created'
    })
    const bound = (role: 'setup' | 'configured_tab') => {
      const terminalHandle = `term_${role}_${dispatch.id}`
      const paneKey = `tab_${role}_${dispatch.id}:leaf-${role}-${dispatch.id}`
      bindWorkerTerminal(db, { dispatchId: dispatch.id, terminalHandle, paneKey, role })
      return { terminalHandle, paneKey }
    }
    return {
      dispatchId: dispatch.id,
      session,
      agentHandle,
      agentPaneKey,
      setup: bound('setup'),
      tab: bound('configured_tab')
    }
  }

  // The host's terminals: each bound handle still names its pane until closed.
  function host(...workers: ReturnType<typeof startWorker>[]) {
    const panes = new Map<string, string>([
      ...workers.flatMap((worker): [string, string][] => [
        [worker.setup.terminalHandle, worker.setup.paneKey],
        [worker.tab.terminalHandle, worker.tab.paneKey],
        [worker.agentHandle, worker.agentPaneKey]
      ]),
      ['term_opened', 'tab_opened:leaf-opened'],
      ['term_kept', 'tab_kept:leaf-kept'],
      ['term_person', 'tab_person:leaf-person']
    ])
    const closed: string[] = []
    return {
      closed,
      // An Orca restart mints a new handle for the same pane.
      remint: (handle: string, next: string) => {
        panes.set(next, panes.get(handle)!)
        panes.delete(handle)
      },
      runtime: {
        parts: {
          records: {
            getTerminalPaneKey: (handle: string) => panes.get(handle) ?? null,
            getTerminalHandleForPaneKey: (paneKey: string) =>
              [...panes].find(([, pane]) => pane === paneKey)?.[0] ?? null
          },
          orchestration: { getExistingOrchestrationDb: () => db },
          workers: setupTerminals,
          tabClose: {
            closeTerminal: async (handle: string) => {
              closed.push(handle)
              panes.delete(handle)
              // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the code under test never reads the close receipt.
              return {} as never
            }
          }
        }
      }
    }
  }

  it('a stop during a running setup leaves it running, and no longer bound to the worker', async () => {
    const worker = startWorker(botChat, 'running')
    runningSetups.add(worker.setup.terminalHandle)
    // It shows no closes-soon countdown while it runs, since the worker's close leaves it open.
    expect(paneAutoCloseState(db, setupTerminals, worker.setup.paneKey)).toBeUndefined()
    const { runtime, closed } = host(worker)
    await closeStoppedWorkerTerminals(runtime, db, worker.dispatchId)
    expect(closed).toEqual([worker.tab.terminalHandle])
    expect(paneAutoCloseState(db, setupTerminals, worker.setup.paneKey)).toBeUndefined()

    // Finishing later does not close it with a worker that is gone.
    runningSetups.clear()
    db.workerStages.updateWorkerSetupEvidence({
      dispatchId: worker.dispatchId,
      setupState: 'succeeded',
      effects: []
    })
    await closeWorkerBoundTerminals(runtime, db, worker.dispatchId)
    expect(closed).toEqual([worker.tab.terminalHandle])
  })

  it('Keep open on a bound terminal keeps only that one', async () => {
    const worker = startWorker(botChat)
    // A bound terminal shows the worker's own countdown and names the worker's pane.
    expect(paneAutoCloseState(db, setupTerminals, worker.agentPaneKey)).toEqual({
      kept: false,
      closesAt: null
    })
    expect(paneAutoCloseState(db, setupTerminals, worker.setup.paneKey)).toEqual({
      kept: false,
      closesAt: null,
      boundTo: {
        paneKey: worker.agentPaneKey,
        worktreeId: 'repo::/worktrees/child',
        name: 'work',
        agent: null
      }
    })

    // With auto-close off the worker is still told apart from a terminal that only closes with it.
    db.workerAutoReleaseEnabled = () => false
    expect(paneAutoCloseState(db, setupTerminals, worker.agentPaneKey)).toBeNull()
    expect(paneAutoCloseState(db, setupTerminals, worker.setup.paneKey)).toBeUndefined()
    db.workerAutoReleaseEnabled = undefined

    keepPaneOpen(db, worker.setup.paneKey)
    expect(paneAutoCloseState(db, setupTerminals, worker.setup.paneKey)).toBeUndefined()
    expect(paneAutoCloseState(db, setupTerminals, worker.agentPaneKey)).toEqual({
      kept: false,
      closesAt: null
    })

    const { runtime, closed } = host(worker)
    await closeWorkerBoundTerminals(runtime, db, worker.dispatchId)
    expect(closed).toEqual([worker.tab.terminalHandle])
  })

  it('a cleanup that fails partway never rejects, and the next call closes what is left', async () => {
    const worker = startWorker(botChat)
    const { runtime, closed } = host(worker)
    const failing = {
      parts: {
        ...runtime.parts,
        records: {
          ...runtime.parts.records,
          getTerminalPaneKey: (handle: string) => {
            if (handle === worker.tab.terminalHandle) {
              throw new Error('lookup failed')
            }
            return runtime.parts.records.getTerminalPaneKey(handle)
          }
        }
      }
    }
    await expect(closeWorkerBoundTerminals(failing, db, worker.dispatchId)).resolves.toBeUndefined()
    expect(closed).toEqual([worker.setup.terminalHandle])
    await closeStoppedWorkerTerminals(runtime, db, worker.dispatchId)
    expect(closed).toEqual([worker.setup.terminalHandle, worker.tab.terminalHandle])
  })

  it('never closes a handle that now names another pane', async () => {
    const worker = startWorker(botChat)
    const { runtime, closed } = host(worker)
    await closeWorkerBoundTerminals(
      {
        parts: {
          ...runtime.parts,
          records: {
            ...runtime.parts.records,
            getTerminalPaneKey: (handle) =>
              handle === worker.tab.terminalHandle
                ? 'tab_other:leaf-other'
                : runtime.parts.records.getTerminalPaneKey(handle)
          }
        }
      },
      db,
      worker.dispatchId
    )
    expect(closed).toEqual([worker.setup.terminalHandle])
  })
})
