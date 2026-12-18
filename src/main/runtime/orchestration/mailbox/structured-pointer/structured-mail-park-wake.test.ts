import { afterEach, describe, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import type { AgentJournalMessageItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { OrchestrationDb } from '../../db/orchestration-db'
import { currentRunCoordinatorOrcaSessionId } from '../../db/runs/run-coordinator-orca-session'
import { OrchestrationStructuredMailboxPointerDelivery } from './structured-mailbox-pointer-delivery'
import type { StructuredPointerSendOutcome } from './structured-mailbox-pointer-host-contract'
import { wakeParkedStructuredMail } from './structured-mail-park-wake'

const SESSION = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c0b21')
const openDbs = new Set<OrchestrationDb>()

afterEach(() => {
  for (const db of openDbs) {
    db.close()
  }
  openDbs.clear()
})

describe('wakeParkedStructuredMail', () => {
  it('redelivers only when a fence exists after wake; otherwise backs off', async () => {
    const redeliver = vi.fn()
    const scheduleRefused = vi.fn()
    wakeParkedStructuredMail({
      wakeQueue: async () => undefined,
      redeliver,
      scheduleRefused,
      currentFence: () => 1,
      sessionId: SESSION,
      mailboxHandle: 'run:1'
    })
    expect(scheduleRefused).toHaveBeenCalledTimes(1)
    await Promise.resolve()
    await Promise.resolve()
    expect(redeliver).toHaveBeenCalledWith('run:1')

    wakeParkedStructuredMail({
      wakeQueue: async () => undefined,
      redeliver,
      currentFence: () => null,
      sessionId: SESSION,
      mailboxHandle: 'run:null'
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(redeliver).toHaveBeenCalledTimes(1)

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    wakeParkedStructuredMail({
      wakeQueue: async () => {
        throw new Error('attach refused')
      },
      redeliver,
      currentFence: () => 1,
      sessionId: SESSION,
      mailboxHandle: 'run:2'
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(warn).toHaveBeenCalled()
    expect(redeliver).toHaveBeenCalledTimes(1)
    warn.mockRestore()
  })
})

describe('structured mail park wakes reachable chats', () => {
  it('wakes without immediate redeliver when admission parks on a null fence', async () => {
    const { mailbox, wakes, redelivers, drain } = harness({ fence: null })
    await drain(mailbox)
    expect(wakes).toEqual([{ sessionId: SESSION, mailboxHandle: mailbox }])
    expect(redelivers).not.toContain(mailbox)
  })

  it('wakes and redelivers when admission parks on an unattached send', async () => {
    const { mailbox, wakes, redelivers, drain, sends } = harness({
      plan: () => ({ kind: 'unattached' })
    })
    await drain(mailbox)
    expect(sends).toHaveLength(1)
    expect(wakes).toEqual([{ sessionId: SESSION, mailboxHandle: mailbox }])
    expect(redelivers).toContain(mailbox)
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
  db.insertMessage({
    runId: run.id,
    from: 'worker-1',
    to: mailbox,
    subject: 'Update',
    body: 'owner answer'
  })
  const wakes: { sessionId: string; mailboxHandle?: string }[] = []
  const redelivers: string[] = []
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
    redeliver: (handle) => {
      redelivers.push(handle)
    },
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
      wakeQueue: async (sessionId, mailboxHandle) => {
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
    redelivers,
    sends,
    drain: async (handle: string) => {
      delivery.deliverForHandle(handle)
      await delivery.afterPass(handle, async () => undefined)
      await Promise.resolve()
      await Promise.resolve()
      await delivery.afterPass(handle, async () => undefined)
    }
  }
}
