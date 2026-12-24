import { afterEach, describe, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import type { AgentJournalMessageItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { OrchestrationDb } from '../../db/orchestration-db'
import { currentRunCoordinatorOrcaSessionId } from '../../db/runs/run-coordinator-orca-session'
import { OrchestrationStructuredMailboxPointerDelivery } from './structured-mailbox-pointer-delivery'
import type { StructuredPointerSendOutcome } from './structured-mailbox-pointer-host-contract'
import { wakeParkedStructuredMail } from './structured-mail-park-wake'
import { allowBotChatRestartWake, wakeStructuredMailQueue } from './restored-mail-admission'

const SESSION = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c0b21')
const openDbs = new Set<OrchestrationDb>()

afterEach(() => {
  allowBotChatRestartWake(null)
  for (const db of openDbs) {
    db.close()
  }
  openDbs.clear()
})

describe('wakeParkedStructuredMail', () => {
  it('redelivers only when a wake makes a missing fence usable', async () => {
    const redeliver = vi.fn()
    const scheduleRefused = vi.fn()
    let fence: number | null = null
    wakeParkedStructuredMail({
      wakeQueue: async () => {
        fence = 1
      },
      redeliver,
      scheduleRefused,
      currentFence: () => fence,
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
      currentFence: () => 1,
      sessionId: SESSION,
      mailboxHandle: 'run:same'
    })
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

  it('redelivers when the wake opens a cold journal at an unchanged fence, once', async () => {
    const redeliver = vi.fn()
    let open = false
    const wake = {
      wakeQueue: async () => {
        open = true
      },
      redeliver,
      currentFence: () => 1,
      journalOpen: () => open,
      sessionId: SESSION,
      mailboxHandle: 'run:cold'
    }
    wakeParkedStructuredMail(wake)
    await Promise.resolve()
    await Promise.resolve()
    expect(redeliver).toHaveBeenCalledWith('run:cold')
    // Already open: the next wake attaches nothing new, so no immediate redeliver (backoff governs).
    wakeParkedStructuredMail(wake)
    await Promise.resolve()
    await Promise.resolve()
    expect(redeliver).toHaveBeenCalledTimes(1)
  })
})

describe('structured mail park wakes reachable chats', () => {
  it('wakes without immediate redeliver when admission parks on a null fence', async () => {
    const { mailbox, wakes, redelivers, drain } = harness({ fence: null })
    await drain(mailbox)
    expect(wakes).toEqual([{ sessionId: SESSION, mailboxHandle: mailbox }])
    expect(redelivers).not.toContain(mailbox)
  })

  it('redelivers a null-fence park once the wake makes the fence usable', async () => {
    const { mailbox, wakes, redelivers, drain } = harness({ fence: null, fenceAfterWake: 1 })
    await drain(mailbox)
    expect(wakes).toEqual([{ sessionId: SESSION, mailboxHandle: mailbox }])
    expect(redelivers).toContain(mailbox)
  })

  it('wakes an unattached park and retries on the refused backoff', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    try {
      const { mailbox, wakes, redelivers, drain, sends, settle } = harness({
        plan: () => ({ kind: 'unattached' })
      })
      await drain(mailbox)
      expect(sends).toHaveLength(1)
      expect(wakes).toEqual([{ sessionId: SESSION, mailboxHandle: mailbox }])
      expect(redelivers).not.toContain(mailbox)

      await vi.advanceTimersByTimeAsync(100)
      await settle(mailbox)
      expect(sends).toHaveLength(2)
      expect(redelivers).not.toContain(mailbox)
    } finally {
      vi.useRealTimers()
    }
  })

  // Issue 72232's parked shape at the wake seam: a cold journal, a record behind a non-null fence,
  // the first send unattached. The real wakeStructuredMailQueue attachCold must open the journal
  // and a fresh mailbox pass must deliver (row read) without waiting out the refused backoff.
  it('delivers parked mail to a cold reachable chat through the real wake', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    try {
      allowBotChatRestartWake(() => false)
      const { mailbox, sends, drain, messageId, db } = harness({
        coldJournal: true,
        realWake: true,
        realRedeliver: true,
        observeAccepted: true
      })
      await drain(mailbox)
      expect(sends).toHaveLength(2)
      expect(db.getMessageById(messageId)?.read).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
  })
})

function harness(options: {
  fence?: number | null
  fenceAfterWake?: number
  plan?: () => StructuredPointerSendOutcome
  /** Start with no open journal: sends are unattached until the wake opens it. */
  coldJournal?: boolean
  /** Route wakes through the real wakeStructuredMailQueue over a fake structured host. */
  realWake?: boolean
  /** Let park wakes redeliver into this delivery instead of only recording redelivers. */
  realRedeliver?: boolean
  /** Observe sent cards as accepted, so settlement marks their rows read. */
  observeAccepted?: boolean
}) {
  const db = new OrchestrationDb(':memory:')
  openDbs.add(db)
  const run = db.createRun({
    objective: 'park-wake',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: SESSION
  })
  const mailbox = `run:${run.id}`
  const message = db.insertMessage({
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
  let journalOpen = !options.coldJournal
  let sentBody: AgentJournalMessageItem | null = null
  // The structured-host seam the real wake drives: opening the conversation opens the journal.
  const structuredHost = {
    deps: {
      store: {
        getRecord: () => ({
          lease: { claimStatus: 'released' },
          location: { workspaceId: 'w', executionHostId: null }
        }),
        isSessionExplicitlyClosed: () => false,
        getConversation: () => ({ currentFence: 1 })
      }
    },
    conversation: async () => {
      journalOpen = true
      return { journal: {} }
    },
    serialize: async <T>(_sessionId: string, task: () => Promise<T>) => task(),
    wakeQueuedMessages: Object.assign(() => {}, { andDeliver: async () => {} })
  }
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
    ...(options.realRedeliver
      ? {}
      : {
          redeliver: (handle: string) => {
            redelivers.push(handle)
          }
        }),
    host: {
      send: async (input) => {
        sends.push(input)
        if (options.coldJournal && !journalOpen) {
          return { kind: 'unattached' } as const
        }
        sentBody = input.body
        const outcome = plan()
        if (outcome.kind === 'sent' || outcome.kind === 'queued') {
          input.admitted?.()
        }
        return outcome
      },
      observe: async () => ({ kind: 'unknown' }),
      observeMail: async () => ({
        epoch: '',
        state: options.observeAccepted
          ? ({ kind: 'accepted' } as const)
          : ({ kind: 'unknown' } as const),
        body: options.observeAccepted ? sentBody : (null as AgentJournalMessageItem | null),
        withdrawal: 'unknown'
      }),
      wakeQueue: async (sessionId, mailboxHandle) => {
        wakes.push({ sessionId, ...(mailboxHandle ? { mailboxHandle } : {}) })
        if (options.realWake) {
          await wakeStructuredMailQueue(structuredHost as never, sessionId, mailboxHandle, {
            attachCold: true
          })
          return
        }
        if (options.fenceAfterWake !== undefined) {
          fence = options.fenceAfterWake
        }
      },
      withdraw: async () => ({ kind: 'unknown' }),
      currentFence: () => fence,
      journalOpen: () => journalOpen,
      watchJournal: () => () => {}
    }
  })
  return {
    mailbox,
    messageId: message.id,
    db,
    wakes,
    redelivers,
    sends,
    settle: (handle: string) => delivery.afterPass(handle, async () => undefined),
    drain: async (handle: string) => {
      delivery.deliverForHandle(handle)
      await delivery.afterPass(handle, async () => undefined)
      await Promise.resolve()
      await Promise.resolve()
      await delivery.afterPass(handle, async () => undefined)
    }
  }
}
