import { afterEach, expect, it } from 'vitest'
import { QueuedMessageAdmissionUnavailableError } from '../../../agent-session-journal/queued-messages/queued-message-consume-error'
import { USAGE_LIMIT_UNKNOWN_RESET_HOLD_MS } from '../../../agent-session-journal/queued-messages/usage-limit-mail-hold-facts'
import { StructuredAgentSessionQueuedMessageDrain } from '../../delivery/structured-agent-session-queued-messages'
import { captureHostStructuredAgentSessionWork } from '../../observations/structured-agent-session-read-work'
import { UsageLimitAccountHolds } from '../../recovery/structured-agent-session-usage-limit-account-hold'
import {
  evaluateUsageLimitMailHold,
  UsageLimitMailHoldTracker
} from '../../recovery/structured-agent-session-usage-limit-mail-hold'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import {
  eventually,
  type RigSendOptions
} from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { appendUsageLimitedTurn } from './structured-agent-session-usage-limited-turn.test-fixture'

const RESET = NOW + 60_000
const AGENT_MAIL: RigSendOptions = {
  internal: true,
  from: {
    kind: 'agent',
    senders: [],
    orchestration: { message: 'mail-notice', mailbox: 'fixture', dispatchId: null, messages: [] }
  }
}

let rig: QueuedMessageTestRig | undefined
afterEach(async () => rig?.dispose())

it('preserves blocked holds across null cuts until reset and retries failed async wakes (#73499)', async () => {
  let clock = NOW
  const wakes: { resolve: () => void; reject: (error: Error) => void }[] = []
  const current = await createQueuedMessageTestRig({
    now: () => clock,
    usageLimitAutoContinue: {
      isEnabled: () => false,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {}
    }
  })
  rig = current
  const tracker = new UsageLimitMailHoldTracker({
    host: {
      store: current.store,
      logger: current.host.deps.logger,
      usageLimitAutoContinue: {
        isEnabled: () => false,
        isWorkspaceAsleep: () => false,
        subscribe: () => () => {}
      }
    },
    holds: new UsageLimitAccountHolds(),
    attempts: new Map(),
    now: () => clock,
    onReleased: () =>
      new Promise<void>((resolve, reject) => {
        wakes.push({ resolve, reject })
      })
  })
  const cut = { turnItemId: 'limit-turn', resetsAt: RESET, turnEndedAt: NOW, chain: 0 }

  expect(tracker.observe(SESSION, cut)).toBe('blocked')
  expect(tracker.observe(SESSION, null)).toBe('none')
  expect(tracker.facts(SESSION).blockedTurnItemId).toBe('limit-turn')

  clock = RESET + 1_000
  expect(tracker.facts(SESSION).blockedTurnItemId).toBeUndefined()
  expect(tracker.facts(SESSION).releasedTurnItemId).toBe('limit-turn')

  tracker.reconcile(SESSION, cut)
  tracker.reconcile(SESSION, cut)
  expect(wakes).toHaveLength(1)

  wakes[0]!.reject(new Error('cold open failed'))
  await Promise.resolve()
  await Promise.resolve()
  tracker.reconcile(SESSION, cut)
  expect(wakes).toHaveLength(2)

  wakes[1]!.resolve()
  await Promise.resolve()
  await Promise.resolve()
  tracker.reconcile(SESSION, cut)
  expect(wakes).toHaveLength(2)
})

it('keeps future hold.resetsAt blocked when unknownReset is true and retries failed drain schedules (#73499)', async () => {
  const clock = NOW + USAGE_LIMIT_UNKNOWN_RESET_HOLD_MS + 10_000
  const current = await createQueuedMessageTestRig({
    now: () => clock,
    usageLimitAutoContinue: {
      isEnabled: () => false,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {}
    }
  })
  rig = current
  const holds = new UsageLimitAccountHolds()
  const verdictSpy = holds.verdict.bind(holds)
  holds.verdict = (...args) => ({
    ...verdictSpy(...args),
    unknownReset: true,
    resetsAt: clock + 60_000
  })
  const cut = { turnItemId: 'limit-turn', resetsAt: RESET, turnEndedAt: NOW, chain: 0 }
  expect(
    evaluateUsageLimitMailHold({
      host: {
        store: current.store,
        logger: current.host.deps.logger,
        usageLimitAutoContinue: {
          isEnabled: () => false,
          isWorkspaceAsleep: () => false,
          subscribe: () => () => {}
        }
      },
      holds,
      attempts: new Map(),
      id: SESSION,
      cut,
      now: clock
    })
  ).toBe('blocked')

  let failOnce = true
  let steps = 0
  let lastDrain: Promise<void> | undefined
  const session = current.host.collaboratorsForTests().sessions.get(SESSION)!
  const drain = new StructuredAgentSessionQueuedMessageDrain({
    sessions: new Map([[SESSION, session]]),
    getRecord: (id) => current.store.getRecord(id),
    serialize: (_id, task) => task(),
    conversationFence: () => 1,
    captureSelection: async () => {
      steps += 1
      if (failOnce) {
        failOnce = false
        throw new Error('transient claim failure')
      }
      throw new Error('retry ran')
    },
    wakeDelivery: () => {},
    logger: current.host.deps.logger
  })
  const tracker = new UsageLimitMailHoldTracker({
    host: {
      store: current.store,
      logger: current.host.deps.logger,
      usageLimitAutoContinue: {
        isEnabled: () => false,
        isWorkspaceAsleep: () => false,
        subscribe: () => () => {}
      }
    },
    holds: new UsageLimitAccountHolds(),
    attempts: new Map(),
    now: () => clock,
    onReleased: (id) => {
      lastDrain = drain.scheduleAndWait(id)
      return lastDrain
    }
  })
  session.journal.queuedMessages.adoptWaitingCount(1)
  tracker.reconcile(SESSION, cut)
  await lastDrain?.catch(() => undefined)
  await Promise.resolve()
  expect(steps).toBe(1)

  tracker.reconcile(SESSION, cut)
  await lastDrain?.catch(() => undefined)
  await Promise.resolve()
  expect(steps).toBe(2)
})

it('keeps mail release retryable when admission defers on QueuedMessageAdmissionUnavailableError (#73499)', async () => {
  let clock = NOW
  const current = await createQueuedMessageTestRig({
    now: () => clock,
    usageLimitAutoContinue: {
      isEnabled: () => false,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {}
    }
  })
  rig = current
  const { host, store } = current
  await eventually(() =>
    expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
  )
  await store.setSessionTabVisibility(SESSION, true)
  const session = host.collaboratorsForTests().sessions.get(SESSION)!
  const fence = () => store.getRecord(SESSION)!.lease.runtimeFence
  await appendUsageLimitedTurn(session.journal, { fence: fence(), resetsAt: RESET })
  const mail = await current.send('item comment update', 'queue-if-active', AGENT_MAIL).result
  if (!mail.ok || !('queued' in mail.value)) {
    throw new Error(`expected agent mail to queue behind usage limit: ${JSON.stringify(mail)}`)
  }
  const cut = (await session.journal.reads.usageLimitCut())!
  clock = RESET + 1_000
  const sessions = new Map([[SESSION, session]])
  let admissionUnavailable = true
  let delivered = 0
  let wakes = 0
  let lastDrain: Promise<void> | undefined
  const drain = new StructuredAgentSessionQueuedMessageDrain({
    sessions,
    getRecord: (id) => store.getRecord(id),
    serialize: (_id, task) => task(),
    conversationFence: fence,
    assertQueuedMessageAllowed: () => {
      if (admissionUnavailable) {
        throw new QueuedMessageAdmissionUnavailableError('group store busy')
      }
    },
    captureSelection: async (id, journal) => ({
      authority: captureHostStructuredAgentSessionWork({ store, sessions }, id, journal),
      child: session.child
        ? {
            fence: session.child.fence,
            acquisitionGeneration: session.child.generation,
            ready: session.child.phase === 'ready',
            closing: !!session.child.close,
            stopping: false
          }
        : null,
      steering: { kind: 'other' },
      mailJoinsTurn: true
    }),
    wakeDelivery: () => {
      delivered += 1
    },
    logger: host.deps.logger
  })
  const tracker = new UsageLimitMailHoldTracker({
    host: {
      store,
      logger: host.deps.logger,
      usageLimitAutoContinue: {
        isEnabled: () => false,
        isWorkspaceAsleep: () => false,
        subscribe: () => () => {}
      }
    },
    holds: new UsageLimitAccountHolds(),
    attempts: new Map(),
    now: () => clock,
    onReleased: (id) => {
      wakes += 1
      lastDrain = drain.scheduleAndWait(id)
      return lastDrain
    }
  })

  const originalMailHoldFacts = host.usageLimitContinue.mailHoldFacts
  host.usageLimitContinue.mailHoldFacts = (id) =>
    id === SESSION ? tracker.facts(id) : originalMailHoldFacts(id)
  try {
    tracker.reconcile(SESSION, cut)
    await expect(lastDrain).rejects.toBeInstanceOf(QueuedMessageAdmissionUnavailableError)
    await Promise.resolve()
    expect(wakes).toBe(1)
    expect(delivered).toBe(0)

    admissionUnavailable = false
    tracker.reconcile(SESSION, cut)
    await lastDrain
    await Promise.resolve()
    expect(wakes).toBe(2)
    expect(delivered).toBe(1)

    tracker.reconcile(SESSION, cut)
    expect(wakes).toBe(2)
  } finally {
    drain.dispose()
  }
})
