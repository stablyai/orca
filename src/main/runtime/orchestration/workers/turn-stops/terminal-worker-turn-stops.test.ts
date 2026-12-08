import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  createOrcaSessionId,
  formatOrcaSessionAddress
} from '../../../../../shared/agent-session/identity/orca-session-address'
import { OrchestrationDb } from '../../db/orchestration-db'
import {
  formatWorkingTurnFence,
  nextWorkerPresence,
  readMaxMessageSequence,
  readWorkingTurnAfterSequence,
  writeWorkerPresence
} from '../../db/worker-presence/worker-presence-store'
import { TerminalWorkerTurnStops } from './terminal-worker-turn-stops'

const PANE_KEY = 'tab-1:leaf-1'
const HANDLE = 'terminal-handle-1'
const COORDINATOR_SESSION = createOrcaSessionId(() => '33333333-3333-4333-8333-333333333333')
const COORDINATOR = formatOrcaSessionAddress(COORDINATOR_SESSION)

describe('terminal worker turn boundaries', () => {
  let db: OrchestrationDb
  let runId: string
  let dispatchId: string

  beforeEach(() => {
    db = new OrchestrationDb(':memory:')
    runId = db.createRun({
      objective: 'bound the terminal turn that stops',
      coordinatorHandle: COORDINATOR,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: COORDINATOR_SESSION
    }).id
    dispatchId = db.createDispatchContext({
      taskId: db.createTask({ spec: 'stay in one terminal', runId }).id,
      assigneeHandle: HANDLE,
      assigneePaneKey: PANE_KEY,
      creator: { kind: 'session', orcaSessionId: COORDINATOR_SESSION },
      maxDepth: Number.MAX_SAFE_INTEGER
    }).id
  })

  afterEach(() => {
    db.close()
  })

  /** A turn that began before `sequence`, whose rest was never recorded: its report was retracted. */
  function workingSince(sequence: number): void {
    writeWorkerPresence(
      db,
      dispatchId,
      nextWorkerPresence(null, {
        presence: 'working',
        fence: formatWorkingTurnFence(1, sequence),
        report: null
      })
    )
  }

  function createStops(): TerminalWorkerTurnStops {
    return new TerminalWorkerTurnStops({
      getDb: () => db,
      isWaitingForMail: () => false,
      notify: () => {},
      readHookRow: () => null,
      setTimer: () => ({ cancel: () => {} }),
      getHandle: () => HANDLE,
      getProcessIncarnation: () => null,
      readScreen: async () => ({
        handle: HANDLE,
        status: 'running',
        tail: [],
        truncated: false,
        nextCursor: null
      }),
      takeOpenApproval: async () => null,
      markApprovalReported: () => {}
    })
  }

  function coordinatorMail(subject: string): void {
    db.insertMessage({
      from: COORDINATOR,
      to: `dispatch:${dispatchId}`,
      subject,
      body: 'keep going',
      type: 'status',
      runId
    })
  }

  it('bounds the new turn at its own start when the worker moves into working again', () => {
    workingSince(0)
    coordinatorMail('step 1')
    coordinatorMail('step 2')
    expect(readWorkingTurnAfterSequence(db, dispatchId)).toBe(0)
    createStops().observe({
      kind: 'moved',
      paneKey: PANE_KEY,
      workspace: { worktreeId: 'repo::/w', sshHostId: null },
      from: 'rest',
      to: 'working',
      at: 0,
      transition: 'prompt-submitted'
    })
    expect(readWorkingTurnAfterSequence(db, dispatchId)).toBe(readMaxMessageSequence(db))
  })

  it('keeps the stored turn when an approval prompt resumes the same turn', () => {
    workingSince(0)
    coordinatorMail('step 1')
    createStops().observe({
      kind: 'moved',
      paneKey: PANE_KEY,
      workspace: { worktreeId: 'repo::/w', sshHostId: null },
      from: 'needs-you',
      to: 'working',
      at: 0,
      transition: null
    })
    expect(readWorkingTurnAfterSequence(db, dispatchId)).toBe(0)
  })

  it('keeps the stored turn when a restored pane is seeded as working', () => {
    workingSince(0)
    coordinatorMail('step 1')
    coordinatorMail('step 2')
    createStops().observe({
      kind: 'seeded',
      paneKey: PANE_KEY,
      workspace: { worktreeId: 'repo::/w', sshHostId: null },
      phase: 'working',
      at: 0
    })
    expect(readWorkingTurnAfterSequence(db, dispatchId)).toBe(0)
  })
})
