import { afterEach, describe, expect, it } from 'vitest'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import type { AgentJournalMessageItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { OrchestrationDb } from '../../db/orchestration-db'
import { currentRunCoordinatorOrcaSessionId } from '../../db/runs/run-coordinator-orca-session'
import { OrchestrationStructuredMailboxPointerDelivery } from './structured-mailbox-pointer-delivery'
import type { StructuredPointerSendOutcome } from './structured-mailbox-pointer-host-contract'

const SESSION = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c0b21')
const openDbs = new Set<OrchestrationDb>()

afterEach(() => {
  for (const db of openDbs) {
    db.close()
  }
  openDbs.clear()
})

describe('structured mail park wakes reachable chats', () => {
  it('wakes when admission parks on a null fence', async () => {
    const { mailbox, message, wakes, drain } = harness({ fence: null })
    await drain(mailbox)
    expect(message()).toMatchObject({ read: 0 })
    expect(wakes).toEqual([{ sessionId: SESSION, mailboxHandle: mailbox }])
  })

  it('wakes when admission parks on an unattached host send', async () => {
    const { mailbox, message, wakes, drain, sends } = harness({
      plan: () => ({ kind: 'unattached' })
    })
    await drain(mailbox)
    expect(sends).toHaveLength(1)
    expect(message()).toMatchObject({ read: 0 })
    expect(wakes).toEqual([{ sessionId: SESSION, mailboxHandle: mailbox }])
  })
})

function harness(options: { fence?: number | null; plan?: () => StructuredPointerSendOutcome }) {
  const db = new OrchestrationDb(':memory:')
  openDbs.add(db)
  const run = db.createRun({
    objective: 'park-wake',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: SESSION
  })
  const mailbox = `run:${run.id}`
  const inserted = db.insertMessage({
    runId: run.id,
    from: 'worker-1',
    to: mailbox,
    subject: 'Update',
    body: 'owner answer'
  })
  const wakes: { sessionId: string; mailboxHandle?: string }[] = []
  const sends: unknown[] = []
  let fence: number | null = options.fence === undefined ? 1 : options.fence
  const plan = options.plan ?? (() => ({ kind: 'sent' as const, state: 'unknown' as const }))
  const delivery = new OrchestrationStructuredMailboxPointerDelivery({
    getDb: () => db,
    getMessageWaiters: () => undefined,
    resolveStructuredTarget: (handle) => {
      const row = handle.startsWith('run:') ? db.getRun(handle.slice(4)) : null
      const owner = row ? currentRunCoordinatorOrcaSessionId(row) : null
      return owner ? { sessionId: owner, dispatchId: null } : null
    },
    getCliCommand: () => 'orca',
    senderSnapshot: () => ({ name: 'Worker', agent: null }),
    startRetryDelaysMs: [100],
    host: {
      send: async (input) => {
        sends.push(input)
        const outcome = plan()
        if (outcome.kind === 'sent' || outcome.kind === 'queued') {
          input.admitted?.()
        }
        return outcome
      },
      observe: async () => ({ kind: 'unknown' }),
      observeMail: async () => ({
        epoch: '',
        state: { kind: 'unknown' },
        body: null as AgentJournalMessageItem | null,
        withdrawal: 'unknown'
      }),
      wakeQueue: (sessionId, mailboxHandle) => {
        wakes.push({ sessionId, ...(mailboxHandle ? { mailboxHandle } : {}) })
      },
      withdraw: async () => ({ kind: 'unknown' }),
      currentFence: () => fence,
      watchJournal: () => () => {}
    }
  })
  return {
    mailbox,
    wakes,
    sends,
    message: () => db.getMessageById(inserted.id)!,
    drain: async (handle: string) => {
      delivery.deliverForHandle(handle)
      await delivery.afterPass(handle, async () => undefined)
      await Promise.resolve()
      await delivery.afterPass(handle, async () => undefined)
    }
  }
}
