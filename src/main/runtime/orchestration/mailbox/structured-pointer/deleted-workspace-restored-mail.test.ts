import { afterEach, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { orchestrationMailNotice } from '../../../../../shared/agent-session/journal/agent-session-message-source'
import type { JournalMailObservation } from '../../../../native-chat/agent-session-journal/submissions/journal-mail-observation'
import { OrchestrationDb } from '../../db/orchestration-db'
import { currentRunCoordinatorOrcaSessionId } from '../../db/runs/run-coordinator-orca-session'
import { OrchestrationStructuredMailboxPointerDelivery } from './structured-mailbox-pointer-delivery'

const SESSION = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c0a21')
const dbs: OrchestrationDb[] = []

afterEach(() => {
  vi.useRealTimers()
  dbs.splice(0).forEach((db) => db.close())
})

function goneChatMailbox({ rejectStart = false } = {}) {
  const db = new OrchestrationDb(':memory:')
  dbs.push(db)
  const run = db.runs.createRun({
    objective: 'gone',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: SESSION
  })
  const mailbox = `run:${run.id}`
  const send = (type?: 'escalation') =>
    db.messages.insertMessage({
      runId: run.id,
      from: 'w',
      to: mailbox,
      subject: 's',
      body: 'b',
      type
    })
  const offered: string[] = []
  const state = { sends: 0, gone: false, escalations: vi.fn(), offered }
  const observation = {
    epoch: '',
    state: rejectStart
      ? { kind: 'rejected', cancelled: false, recovered: false, retryable: false }
      : { kind: 'accepted' },
    body: null,
    withdrawal: 'unknown'
  } satisfies JournalMailObservation
  // A new delivery over the same database is what a restart sees.
  const startDelivery = () =>
    new OrchestrationStructuredMailboxPointerDelivery({
      getDb: () => db,
      getMessageWaiters: () => undefined,
      resolveStructuredTarget: (handle) => {
        const owner = currentRunCoordinatorOrcaSessionId(db.runs.getRun(handle.slice(4))!)
        return owner ? { sessionId: owner, dispatchId: null } : null
      },
      getCliCommand: () => 'orca',
      senderSnapshot: () => ({ name: 'Worker', agent: null }),
      escalationAdmission: state.escalations,
      startRetryDelaysMs: [50, 100],
      host: {
        send: async (input) => {
          state.sends += 1
          for (const message of orchestrationMailNotice(input.body.from)?.messages ?? []) {
            offered.push(message.messageId)
          }
          input.admitted?.()
          return { kind: 'sent', state: observation.state.kind }
        },
        chatGone: () => state.gone,
        observe: async () => observation.state,
        observeMail: async () => observation,
        wakeQueue: () => {},
        withdraw: async () => observation.state,
        currentFence: () => 1,
        watchJournal: () => () => {}
      }
    })
  const pass = async (delivery = startDelivery()) => {
    delivery.deliverForHandle(mailbox)
    await delivery.afterPass(mailbox, async () => undefined)
    await Promise.resolve()
    await delivery.afterPass(mailbox, async () => undefined)
  }
  return { db, send, state, startDelivery, pass }
}

it('a send rejected for a removed workspace is not retried, nor sent again after a restart', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  const { db, send, state, startDelivery, pass } = goneChatMailbox({ rejectStart: true })
  const message = send()
  const first = startDelivery()
  await pass(first)
  expect(state.sends).toBe(1)
  // Past every retry delay, then again after a restart: a retryable rejection would send twice more.
  await vi.advanceTimersByTimeAsync(10_000)
  await pass(first)
  await pass()
  expect(state.sends).toBe(1)
  expect(db.inbox.getMessageById(message.id)!.read).toBe(0)
})
