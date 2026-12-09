import { afterEach, describe, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import type { AgentJournalMessageItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  dispatchRejectedByTransientStartFailure,
  wireRefusalIsTransientStartFailure
} from '../../../../../shared/agent-session/requests/structured-agent-session-dispatch-rejection'
import type { JournalMailObservation } from '../../../../native-chat/agent-session-journal/journal-mail-observation'
import { OrchestrationDb } from '../../db/orchestration-db'
import { currentRunCoordinatorOrcaSessionId } from '../../db/runs/run-coordinator-orca-session'
import { offerMailToAnyAgent, offerRestoredMailOnlyToRunningAgent } from './restored-mail-admission'
import { OrchestrationStructuredMailboxPointerDelivery } from './structured-mailbox-pointer-delivery'
import type { StructuredPointerSendOutcome } from './structured-mailbox-pointer-host-contract'

const SESSION_A = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c0a11')
const SESSION_B = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c0a12')
const openDbs = new Set<OrchestrationDb>()
const restoredHandles = new Set<string>()

afterEach(() => {
  vi.useRealTimers()
  for (const h of restoredHandles) {
    offerMailToAnyAgent(h)
  }
  restoredHandles.clear()
  for (const db of openDbs) {
    db.close()
  }
  openDbs.clear()
})

const obs = (
  state: JournalMailObservation['state'],
  body: AgentJournalMessageItem | null = null
): JournalMailObservation => ({ epoch: '', state, body, withdrawal: 'unknown' })

function enqueue(db: OrchestrationDb, sessionId: typeof SESSION_A, body: string) {
  const run = db.createRun({
    objective: 'retry-test',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: sessionId
  })
  const mailbox = `run:${run.id}`
  const message = db.insertMessage({
    runId: run.id,
    from: 'worker-1',
    to: mailbox,
    subject: 'Update',
    body
  })
  return { mailbox, message }
}

function createHarness(db: OrchestrationDb, startRetryDelaysMs: readonly number[]) {
  const sends: { sessionId: string; operationId: string; body: AgentJournalMessageItem }[] = []
  const observations = new Map<string, JournalMailObservation>()
  let fence: number | null = 1
  let plan: (op: string) => StructuredPointerSendOutcome = () => ({
    kind: 'sent',
    state: 'unknown'
  })
  const delivery = new OrchestrationStructuredMailboxPointerDelivery({
    getDb: () => db,
    getMessageWaiters: () => undefined,
    resolveStructuredTarget: (handle) => {
      const run = handle.startsWith('run:') ? db.getRun(handle.slice(4)) : null
      const owner = run ? currentRunCoordinatorOrcaSessionId(run) : null
      return owner ? { sessionId: owner, dispatchId: null } : null
    },
    getCliCommand: () => 'orca',
    senderSnapshot: () => ({ name: 'Worker', agent: null }),
    startRetryDelaysMs,
    host: {
      send: async (input) => {
        sends.push({ sessionId: input.sessionId, operationId: input.operationId, body: input.body })
        const outcome = plan(input.operationId)
        if (outcome.kind === 'sent' || outcome.kind === 'queued') {
          input.admitted?.()
        }
        return outcome
      },
      observe: async (s, op) => observations.get(`${s}:${op}`)?.state ?? { kind: 'unknown' },
      observeMail: async (a) =>
        observations.get(`${a.session_id}:${a.operation_id}`) ?? obs({ kind: 'unknown' }),
      wakeQueue: () => {},
      withdraw: async (s, op) => observations.get(`${s}:${op}`)?.state ?? { kind: 'unknown' },
      currentFence: () => fence,
      watchJournal: () => () => {}
    }
  })
  const drain = async (mailbox: string) => {
    delivery.deliverForHandle(mailbox)
    await delivery.afterPass(mailbox, async () => undefined)
    await Promise.resolve()
    await delivery.afterPass(mailbox, async () => undefined)
  }
  return {
    sends,
    delivery,
    drain,
    setFence: (next: number | null) => {
      fence = next
    },
    setPlan: (next: typeof plan) => {
      plan = next
    },
    setObs: (s: string, op: string, o: JournalMailObservation) => observations.set(`${s}:${op}`, o)
  }
}

describe('structured mail bounded start-failure retries', () => {
  it('retries transient rejected sends even after a parked detached-fence resend and delivers on recovery', async () => {
    const db = new OrchestrationDb(':memory:')
    openDbs.add(db)
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    const { mailbox, message } = enqueue(db, SESSION_A, 'item answer payload')
    const h = createHarness(db, [100, 300, 900])
    let attempt = 0
    h.setPlan((op) => {
      attempt += 1
      if (attempt === 1) {
        h.setObs(
          SESSION_A,
          op,
          obs({ kind: 'rejected', cancelled: false, recovered: false, retryable: true })
        )
        return { kind: 'sent', state: 'rejected' }
      }
      h.setObs(SESSION_A, op, obs({ kind: 'accepted' }, h.sends.at(-1)?.body))
      return { kind: 'sent', state: 'accepted' }
    })

    await h.drain(mailbox)
    expect(h.sends).toHaveLength(1)
    expect(db.getMessageById(message.id)!.read).toBe(0)

    h.setFence(null)
    await vi.advanceTimersByTimeAsync(110)
    await h.drain(mailbox)
    expect(h.sends).toHaveLength(1)

    h.setFence(2)
    await vi.advanceTimersByTimeAsync(350)
    await h.drain(mailbox)
    expect(h.sends).toHaveLength(2)
    expect(h.sends[1]!.operationId).not.toBe(h.sends[0]!.operationId)
    expect(db.getMessageById(message.id)!.read).toBe(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('caps alternating refused/rejected failures, skips restored-only rows at boot, and classifies refusals accurately', async () => {
    const db = new OrchestrationDb(':memory:')
    openDbs.add(db)
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    const flaky = enqueue(db, SESSION_A, 'alternating transient failure')
    const h = createHarness(db, [50, 100])
    let n = 0
    h.setPlan((op) => {
      n += 1
      if (n % 2 === 1) {
        h.setObs(
          SESSION_A,
          op,
          obs({ kind: 'rejected', cancelled: false, recovered: false, retryable: true })
        )
        return { kind: 'sent', state: 'rejected' }
      }
      return { kind: 'refused' }
    })
    await h.drain(flaky.mailbox)
    await vi.advanceTimersByTimeAsync(10_000)
    await h.drain(flaky.mailbox)
    expect(h.sends).toHaveLength(3)
    expect(vi.getTimerCount()).toBe(0)

    const restored = enqueue(db, SESSION_B, 'restored after restart')
    offerRestoredMailOnlyToRunningAgent(restored.mailbox)
    restoredHandles.add(restored.mailbox)
    db.reserveStructuredMailSend({
      mailbox_handle: restored.mailbox,
      message_id: restored.message.id,
      session_id: SESSION_B,
      operation_id: 'op-restored',
      minted_at_ms: Date.now()
    })
    h.setObs(
      SESSION_B,
      'op-restored',
      obs({ kind: 'rejected', cancelled: false, recovered: false, retryable: true })
    )
    await h.delivery.withdrawStale([restored.mailbox])
    expect(vi.getTimerCount()).toBe(0)

    expect(
      dispatchRejectedByTransientStartFailure({
        dispatchState: 'rejected',
        reason: null,
        rejection: { kind: 'providerStartFailed' }
      })
    ).toBe(true)
    expect(
      dispatchRejectedByTransientStartFailure({
        dispatchState: 'rejected',
        reason: null,
        rejection: { kind: 'chatClosed' }
      })
    ).toBe(false)
    expect(
      dispatchRejectedByTransientStartFailure({
        dispatchState: 'rejected',
        reason: null,
        rejection: { kind: 'notSignedIn' }
      })
    ).toBe(false)
    expect(
      dispatchRejectedByTransientStartFailure({
        dispatchState: 'rejected',
        reason: null,
        rejection: { kind: 'unconfirmed' }
      })
    ).toBe(false)
    expect(wireRefusalIsTransientStartFailure({ code: 'agent_session_ownership_unknown' })).toBe(
      true
    )
    expect(wireRefusalIsTransientStartFailure({ code: 'execution_owner_reconciling' })).toBe(true)
    expect(wireRefusalIsTransientStartFailure({ code: 'agent_session_conflict' })).toBe(false)
  })
})
