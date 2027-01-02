import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import {
  getRemoteRunLink,
  openRemoteRunLink
} from '../../../../orchestration/db/remote-owned/remote-run-links'
import { ensureRemoteDispatchRecord } from '../../../../orchestration/db/remote-owned/remote-dispatch-identity'
import {
  getRemoteOwnedQuestion,
  recordRemoteDispatchState
} from '../../../../orchestration/db/remote-owned/remote-dispatch-records'
import { startRestingQuestionReconciler } from '../../../../orchestration/mailbox/questions/question-reconciler.test-fixture'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import { remoteAskNotices, retryRemoteAskNotices } from './remote-ask-notices'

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

  it('withdraws an unread reminder when the paired worker settles before the next attempt', async () => {
    vi.stubEnv('ORCA_QUESTION_REMINDER_MINUTES', '10')
    vi.useFakeTimers({ toFake: ['Date'] })
    onTestFinished(() => {
      vi.useRealTimers()
      vi.unstubAllEnvs()
    })
    db.close()
    db = new OrchestrationDb(':memory:')
    const id = askedFromBox()
    const { conversation_id, run_id, dispatch_id } = getRemoteOwnedQuestion(db, id)!
    const link = getRemoteRunLink(db, conversation_id)!
    ensureRemoteDispatchRecord(db, link, { dispatchId: dispatch_id, taskId: 'task_box' }, undefined)
    db.inbox.markAsRead([id], { kind: 'session', sessionId: COORDINATOR })
    vi.setSystemTime(Date.now() + 600_000)
    const { reconciler, stop } = startRestingQuestionReconciler(db, async () => () => 'held', {
      chatRunning: async () => true,
      chatReceiving: () => COORDINATOR
    })
    onTestFinished(stop)
    await reconciler.settled()
    expect(db.runDeliveries.getUnreadRunMailbox(run_id)).toMatchObject([{ thread_id: id }])
    recordRemoteDispatchState(db, dispatch_id, {
      status: 'completed',
      worker_state: 'succeeded',
      last_failure: null,
      agent: null
    })
    reconciler.decideAll()
    await reconciler.settled()
    expect(db.runDeliveries.getUnreadRunMailbox(run_id)).toEqual([])
  })

  it('retires the notice when its worker has settled before the paired computer takes it', async () => {
    call.send.mockResolvedValue({ expired: true })
    const reconciler = start()
    const id = askedFromBox()
    db.inbox.markAsRead([id], { kind: 'session', sessionId: COORDINATOR })
    await decided(reconciler)

    expect(getRemoteOwnedQuestion(db, id)).toMatchObject({ ended: 'dropped', awaiting: null })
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
