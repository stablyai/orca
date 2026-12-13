import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { structuredMailboxCustody } from '../../../orchestration/mailbox/routing/structured-session-mail-target'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerProcessIncarnation
} from '../../../orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import { structuredWorkerCustody } from '../../../orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import {
  createSessionCallerHarness,
  idOf,
  orchestrationRequest,
  resultOf,
  SESSION_X,
  SESSION_Y,
  sessionRecord,
  type SessionCallerHarness,
  WORKSPACE_X
} from './session.test-fixture'

const hostRef = vi.hoisted((): { current: unknown } => ({ current: null }))
vi.mock(
  '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry',
  () => ({
    getStructuredAgentSessionHost: () => hostRef.current,
    onStructuredAgentSessionHostChanged: () => () => {}
  })
)

describe('Run mail to a chat coordinator that was a structured worker', () => {
  let h: SessionCallerHarness

  beforeEach(() => {
    h = createSessionCallerHarness(hostRef, () => ({
      present: true,
      sessionIds: [SESSION_X, SESSION_Y]
    }))
  })

  afterEach(() => {
    h.close()
    vi.restoreAllMocks()
  })

  const runCreate = async (sessionId: string) =>
    idOf(
      resultOf(
        await h.dispatch(
          orchestrationRequest(
            'orchestration.runCreate',
            { objective: 'coordinate' },
            { sessionId }
          )
        )
      ).run
    )

  /** SESSION_Y finishes a Task as a structured worker that SESSION_X dispatched. */
  async function finishStructuredWorker() {
    const handle = mintStructuredWorkerHandle()
    const { dispatch, task } = h.db.createStartingWorkerDispatch({
      taskSpec: 'earlier work',
      taskRunId: await runCreate(SESSION_X),
      creator: { kind: 'session', orcaSessionId: SESSION_X },
      maxDepth: 3,
      startOptions: { agent: 'claude' },
      runtimeEpoch: h.runtime.getRuntimeId()
    })
    h.db.prepareStartingWorkerAuthority({
      dispatchId: dispatch.id,
      handle,
      paneKey: mintStructuredWorkerPaneKey(SESSION_Y),
      processIncarnation: structuredWorkerProcessIncarnation(SESSION_Y),
      hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
      worktreeId: WORKSPACE_X,
      setupState: 'not_applicable',
      effects: [],
      terminalOwnership: 'created'
    })
    h.db.settleWorkerReport({
      taskId: task.id,
      dispatchId: dispatch.id,
      outcome: 'succeeded',
      result: 'done'
    })
    return { handle, dispatchId: dispatch.id }
  }

  it('routes Run mail to a reopened released worker chat that coordinates it', async () => {
    // SESSION_Y finished a Task as a structured worker, then orchestration released it.
    const { dispatchId } = await finishStructuredWorker()
    h.db.settleWorkerTerminalRelease(h.db.requestWorkerTerminalRelease(dispatchId).resource!.id)

    const runId = await runCreate(SESSION_Y)

    expect(structuredMailboxCustody(`run:${runId}`, h.db)).toEqual({
      sessionId: SESSION_Y,
      dispatchId: null
    })
  })

  it('keeps a worker coordinator orchestration has not released but no longer holds elsewhere', async () => {
    const { handle } = await finishStructuredWorker()
    const runId = await runCreate(SESSION_Y)
    h.records.set(SESSION_Y, sessionRecord(SESSION_Y, { lease: { claimStatus: 'conflicted' } }))
    expect(structuredWorkerCustody(handle, h.db)).toBe('elsewhere')

    expect(structuredMailboxCustody(`run:${runId}`, h.db)).toBe('elsewhere')
  })
})
