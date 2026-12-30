import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { openRemoteRunLink } from '../../../../orchestration/db/remote-owned/remote-run-links'
import {
  getRemoteOwnedQuestion,
  recordRemoteAskState
} from '../../../../orchestration/db/remote-owned/remote-dispatch-records'
import { startRestingQuestionReconciler } from '../../../../orchestration/mailbox/questions/question-reconciler.test-fixture'
import { testOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { formatOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import {
  forwardedRemoteAskHold,
  remoteAskNotices,
  retryRemoteAskNotices
} from './remote-ask-notices'

const call = vi.hoisted(() => ({ send: vi.fn() }))
vi.mock('../../../../orchestration/federation/remote-owned/remote-owned-calls', () => ({
  callRemoteOwnedServer: (...args: unknown[]) => call.send(...args)
}))

const COORDINATOR = testOrcaSessionId('33333333-3333-4333-8333-333333333333')

describe("a paired worker's question its coordinator here stopped on", () => {
  let db: OrchestrationDb
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these paths read only the stubbed members.
  const runtime = {
    parts: { orchestration: { getOrchestrationDb: () => db } }
  } as unknown as OrcaRuntimeService

  beforeEach(() => {
    db = new OrchestrationDb(':memory:')
    call.send.mockReset()
  })
  afterEach(() => db.close())

  function askedFromBox(): string {
    const run = db.runs.createRun({
      objective: 'o',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: COORDINATOR
    })
    const link = openRemoteRunLink(db, run.id, {
      environmentId: 'env_box',
      name: 'Build Box',
      peerFingerprint: 'fp-host',
      homePeerFingerprint: 'fp-home',
      pairingRevision: 1
    })
    const question = db.messages.insertMessage({
      from: 'term_w',
      to: `run:${run.id}`,
      subject: 'Question',
      type: 'question',
      runId: run.id
    })
    db.db
      .prepare(
        `INSERT INTO remote_owned_questions (message_id, conversation_id, run_id, environment_id, dispatch_id)
         VALUES (?, ?, ?, 'env_box', 'ctx_box')`
      )
      .run(question.id, link.conversation_id, run.id)
    return question.id
  }

  async function decided(reconciler: { settled(): Promise<void> }) {
    for (let i = 0; i < 4; i++) {
      await new Promise((resolve) => setImmediate(resolve))
      await reconciler.settled()
    }
  }

  function start() {
    const questions = startRestingQuestionReconciler(db, async (taker) =>
      remoteAskNotices(runtime, taker)
    )
    onTestFinished(questions.stop)
    return questions.reconciler
  }

  it('retires the notice when its worker has settled before the paired computer takes it', async () => {
    call.send.mockResolvedValue({ expired: true })
    const reconciler = start()
    const id = askedFromBox()
    db.inbox.markAsRead([id], { kind: 'session', sessionId: COORDINATOR })
    await decided(reconciler)

    expect(getRemoteOwnedQuestion(db, id)).toMatchObject({ ended: 'dropped', awaiting: null })
  })

  it('keeps a held ask waiting until the Run changes coordinator', async () => {
    call.send.mockResolvedValue({})
    const reconciler = start()
    const id = askedFromBox()
    const runId = db.db
      .prepare('SELECT run_id FROM remote_owned_questions WHERE message_id = ?')
      .get(id)!.run_id as string
    const coordinator = formatOrcaSessionAddress(COORDINATOR)
    const question = getRemoteOwnedQuestion(db, id)!
    // A question, another Dispatch, or no sender does not hold this ask.
    expect(
      forwardedRemoteAskHold(
        { to: 'dispatch:ctx_box', threadId: id, from: coordinator, type: 'question' },
        question
      )
    ).toBeUndefined()
    expect(
      forwardedRemoteAskHold(
        { to: 'dispatch:ctx_other', threadId: id, from: coordinator, type: 'status' },
        question
      )
    ).toBeUndefined()
    expect(
      forwardedRemoteAskHold(
        { to: 'dispatch:ctx_box', threadId: id, from: coordinator, type: 'status' },
        question
      )
    ).toEqual({ messageId: id, heldBy: coordinator })
    expect(
      forwardedRemoteAskHold(
        { to: 'dispatch:ctx_box', threadId: id, from: coordinator, type: 'status' },
        question,
        { lifecycle: { action: 'rejected', code: 'worker_stopping' } }
      )
    ).toBeUndefined()
    recordRemoteAskState(db, id, { kind: 'held', by: coordinator })
    expect(getRemoteOwnedQuestion(db, id)).toMatchObject({
      held_by: coordinator,
      held_by_current: 1
    })
    // Another local sender cannot replace the current coordinator's hold.
    recordRemoteAskState(db, id, { kind: 'held', by: 'term_other' })
    expect(getRemoteOwnedQuestion(db, id)).toMatchObject({
      held_by: coordinator,
      held_by_current: 1
    })
    db.inbox.markAsRead([id], { kind: 'session', sessionId: COORDINATOR })
    await decided(reconciler)
    expect(call.send).not.toHaveBeenCalled()
    expect(getRemoteOwnedQuestion(db, id)).toMatchObject({ ended: null, awaiting: 1 })

    // Moving the Run ends the hold; a failed notice while another coordinator leads keeps it awaiting.
    call.send.mockRejectedValueOnce(Object.assign(new Error('offline'), { code: 'runtime_idle_stopped' }))
    db.db
      .prepare(
        'UPDATE runs SET coordinator_handle = ?, coordinator_orca_session_id = NULL WHERE id = ?'
      )
      .run('term_next', runId)
    expect(getRemoteOwnedQuestion(db, id)).toMatchObject({
      held_by: null,
      held_by_current: 0
    })
    reconciler.decideAll()
    await decided(reconciler)
    expect(call.send).toHaveBeenCalledTimes(1)
    expect(getRemoteOwnedQuestion(db, id)).toMatchObject({ ended: null, awaiting: 1 })

    // The old coordinator leading again must not revive its ended hold and suppress this notice.
    db.db
      .prepare(
        'UPDATE runs SET coordinator_handle = NULL, coordinator_orca_session_id = ? WHERE id = ?'
      )
      .run(COORDINATOR, runId)
    reconciler.decideAll()
    await decided(reconciler)
    expect(call.send).toHaveBeenCalledTimes(2)
    expect(getRemoteOwnedQuestion(db, id)).toMatchObject({ ended: 'unanswered', awaiting: null })
  })

  it('keeps a hold when the same coordinator fills in its session id', () => {
    const id = askedFromBox()
    const runId = db.db
      .prepare('SELECT run_id FROM remote_owned_questions WHERE message_id = ?')
      .get(id)!.run_id as string
    db.db
      .prepare('UPDATE runs SET coordinator_handle = ?, coordinator_orca_session_id = NULL WHERE id = ?')
      .run('term_coord', runId)
    recordRemoteAskState(db, id, { kind: 'held', by: 'term_coord' })
    expect(getRemoteOwnedQuestion(db, id)).toMatchObject({
      held_by: 'term_coord',
      held_by_current: 1
    })
    db.db
      .prepare(
        'UPDATE runs SET coordinator_orca_session_id = ?, coordinator_orca_session_id_generation = consumer_generation WHERE id = ?'
      )
      .run(COORDINATOR, runId)
    expect(getRemoteOwnedQuestion(db, id)).toMatchObject({
      held_by: 'term_coord',
      held_by_current: 1
    })
  })

  it.each(['remote_runtime_unavailable', 'runtime_idle_stopped'])(
    "keeps it owed on %s, and sends it on that computer's next pull",
    async (code) => {
      call.send
        .mockRejectedValueOnce(Object.assign(new Error('offline'), { code }))
        .mockResolvedValue({})
      const reconciler = start()
      const id = askedFromBox()
      db.inbox.markAsRead([id], { kind: 'session', sessionId: COORDINATOR })
      await decided(reconciler)
      expect(getRemoteOwnedQuestion(db, id)).toMatchObject({ ended: null, awaiting: 1 })

      retryRemoteAskNotices('env_box')
      await decided(reconciler)

      expect(call.send).toHaveBeenCalledTimes(2)
      expect(getRemoteOwnedQuestion(db, id)).toMatchObject({ ended: 'unanswered', awaiting: null })
    }
  )
})
