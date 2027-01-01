import { afterEach, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { HOST_TEST_LOCATION } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import type * as DistroCatalog from '../../../../wsl/discovery/distro-catalog'
import { noteWslDistroWoken } from '../../../../wsl/discovery/wsl-background-distro-gate'
import { resolveRunningWslDistros } from '../../../../wsl/discovery/wsl-running-distro-cache'
import {
  continueStructuredAgentSessionsAtLaunch,
  structuredAgentSessionLaunchContinuationDeps
} from '../../../agent-session/lifecycle/structured-agent-session-launch-continuation'
import { OrchestrationDb } from '../../db/orchestration-db'
import {
  chatMailHold,
  describeMailboxDeliveryHold
} from '../../mailbox/delivery-hold/mailbox-delivery-hold'
import { OrchestrationStructuredMailboxPointerDelivery } from '../../mailbox/structured-pointer/structured-mailbox-pointer-delivery'
import {
  createStructuredMailboxPointerHost,
  readStructuredMailAdmitFacts
} from '../../mailbox/structured-pointer/structured-mailbox-pointer-host'

// One chat per case: what waits for a distro outlives the case that left it.
const RUNNING = testOrcaSessionId('6a7b8c9d-1e2f-4a3b-8c4d-5e6f7a8b9c0d')
const RESTING = testOrcaSessionId('7a7b8c9d-1e2f-4a3b-8c4d-5e6f7a8b9c0d')
const UNANSWERED = testOrcaSessionId('9a7b8c9d-1e2f-4a3b-8c4d-5e6f7a8b9c0d')
const OUTSIDE = testOrcaSessionId('5a7b8c9d-1e2f-4a3b-8c4d-5e6f7a8b9c0d')
const REASKED = testOrcaSessionId('4a7b8c9d-1e2f-4a3b-8c4d-5e6f7a8b9c0d')
const CUT = testOrcaSessionId('8a7b8c9d-1e2f-4a3b-8c4d-5e6f7a8b9c0d')

const list = vi.hoisted(() => vi.fn(async (): Promise<string[]> => []))
vi.mock('../../../../wsl/discovery/distro-catalog', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroCatalog>()),
  listRunningWslDistrosAsync: (options: object) => resolveRunningWslDistros(list, options)
}))

const { platform } = process
let db: OrchestrationDb | undefined
let rig: QueuedMessageTestRig | undefined

afterEach(async () => {
  vi.useRealTimers()
  Object.defineProperty(process, 'platform', { value: platform })
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  db?.close()
  rig = db = undefined
})

/** What any `wsl --list --running` in the app tells the parts that wait for a distro. */
async function nowRunning(distros: string[]) {
  list.mockResolvedValue(distros)
  await resolveRunningWslDistros(list, {
    startedAfter: performance.now(),
    bypassFailureBackoff: true
  })
}

async function chatIn(distro: string, sessionId: typeof RUNNING) {
  const current = await createQueuedMessageTestRig({
    sessionId,
    restartable: true,
    recoveryCapsule: true,
    location: { ...HOST_TEST_LOCATION, wslDistro: distro }
  })
  rig = current
  setStructuredAgentSessionHost(current.host)
  await current.store.setSessionTabVisibility(sessionId, true)
  await eventually(() =>
    expect(current.host.collaboratorsForTests().sessions.get(sessionId)?.child?.phase).toBe('ready')
  )
  return current
}

function mailTo(sessionId: typeof RUNNING) {
  const mailbox = `orca_session_id:${sessionId}`
  const database = new OrchestrationDb(':memory:')
  db = database
  const delivery = new OrchestrationStructuredMailboxPointerDelivery({
    getDb: () => database,
    getMessageWaiters: () => undefined,
    resolveStructuredTarget: () => ({ sessionId, dispatchId: null }),
    getCliCommand: () => 'orca',
    senderSnapshot: () => ({ name: 'Other', agent: null }),
    host: createStructuredMailboxPointerHost()
  })
  return {
    database,
    delivery,
    pass: () =>
      new Promise<void>((resolve) => delivery.deliverForHandle(mailbox, undefined, resolve)),
    mail: () =>
      database.messages.insertMessage({
        from: 'term_other',
        to: mailbox,
        subject: 'Handoff',
        body: 'Please continue',
        type: 'handoff'
      })
  }
}

it.each([
  { agent: 'running', sessionId: RUNNING },
  { agent: 'resting', sessionId: RESTING }
])(
  'keeps agent mail unread while the distro is stopped, then delivers it once ($agent agent)',
  async ({ agent, sessionId }) => {
    const mailbox = `orca_session_id:${sessionId}`
    const distro = `mail-${agent}`
    const current = await chatIn(distro, sessionId)
    if (agent === 'resting') {
      await current.host.serialize(sessionId, () =>
        current.host
          .collaboratorsForTests()
          .lifetime.stopAgent(sessionId, { cause: 'evict', resting: true })
      )
    }
    const starts = current.starts.mock.calls.length
    const { database, pass, mail } = mailTo(sessionId)
    Object.defineProperty(process, 'platform', { value: 'win32' })

    if (agent === 'running') {
      // No answer about the distro counts as stopped.
      list.mockRejectedValueOnce(new Error('wsl.exe did not answer'))
    }
    mail()
    await pass()
    await nowRunning([])
    await pass()
    expect(current.starts.mock.calls.length).toBe(starts)
    expect(current.dispatch).not.toHaveBeenCalled()
    expect(await current.drafts()).toEqual([])
    expect(database.structuredMailSends.getStructuredMailSends(mailbox)).toEqual([])

    const hold = chatMailHold((await readStructuredMailAdmitFacts(sessionId))!)
    expect(hold && describeMailboxDeliveryHold('The worker', hold)).toContain(
      `runs in the WSL distro ${distro}, which is not running`
    )

    await nowRunning([distro])
    await eventually(() => expect(current.dispatch).toHaveBeenCalledTimes(1))
    const sent = current.dispatch.mock.calls[0]![0]
    expect(JSON.stringify(sent.body)).toContain('Please continue')
    await current.settleAccepted(sent.clientMessageId, 'handoff')
    await pass()
    expect(current.dispatch).toHaveBeenCalledTimes(1)
  }
)

it('stops naming held mail as next to a client that read while the distro was asked again', async () => {
  const current = await chatIn('asked-again', REASKED)
  const { delivery } = mailTo(REASKED)
  const working = await current.workingSend()
  await nowRunning([])
  Object.defineProperty(process, 'platform', { value: 'win32' })
  await current.send('Please continue', 'queue-if-active', {
    internal: true,
    from: {
      kind: 'agent',
      senders: [],
      orchestration: { message: 'task', runId: 'run', taskId: 'task', dispatchId: 'dispatch' }
    }
  }).result
  await current.settleAccepted(working, 'turn')
  const next = async () => {
    const read = await current.host.history({ sessionId: REASKED, direction: 'tail' })
    return read.ok ? read.page.nextQueuedMessageId : undefined
  }
  await eventually(async () => expect(await next()).toBeNull())

  const asked = Promise.withResolvers<string[]>()
  list.mockClear()
  list.mockReturnValue(asked.promise)
  noteWslDistroWoken('asked-again')
  // Settling another mailbox makes the chat's held mail look again.
  delivery.forgetSession(REASKED)
  await eventually(() => expect(list).toHaveBeenCalled())
  let shown: string | null | undefined
  await current.host.subscribe({
    id: 'client',
    sessionId: REASKED,
    emit: (event) => {
      shown = 'nextQueuedMessageId' in event ? event.nextQueuedMessageId : shown
    }
  })
  const [card] = await current.drafts()
  await eventually(() => expect(shown).toBe(card!.messageId))

  asked.resolve([])
  await eventually(() => expect(shown).toBeNull())
  expect(current.dispatch).toHaveBeenCalledTimes(1)
  await nowRunning(['asked-again'])
  await eventually(() => expect(current.dispatch).toHaveBeenCalledTimes(2))
})

it.each([
  { found: 'after one failed list', sessionId: UNANSWERED },
  { found: 'started outside Orca', sessionId: OUTSIDE }
])('looks again by itself for a distro $found', async ({ found, sessionId }) => {
  const distro = found.replaceAll(' ', '-')
  const current = await chatIn(distro, sessionId)
  const { delivery, pass, mail } = mailTo(sessionId)
  await nowRunning([])
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  Object.defineProperty(process, 'platform', { value: 'win32' })
  // Past the lease, so that the mail asks for a list of its own.
  vi.advanceTimersByTime(20_000)
  if (found === 'after one failed list') {
    list.mockRejectedValueOnce(new Error('wsl.exe did not answer'))
  }
  mail()
  await pass()
  // Another mailbox of the chat settling must not end the wait.
  delivery.forgetSession(sessionId)
  await vi.advanceTimersByTimeAsync(1_000)
  expect(current.dispatch).not.toHaveBeenCalled()

  list.mockResolvedValue([distro])
  // On a slow disk the mail starts to wait again only after this jump, so allow a second look.
  await vi.advanceTimersByTimeAsync(30_000)
  await vi.waitFor(async () => {
    await vi.advanceTimersByTimeAsync(1_000)
    expect(current.dispatch).toHaveBeenCalledTimes(1)
  }, 20_000)
})

it('leaves a chat the restart cut to a click while its distro is stopped', async () => {
  const current = await chatIn('cut-by-restart', CUT)
  const sent = await current.workingSend()
  await vi.waitFor(
    async () => expect((await current.submission(sent, CUT))?.handedOverAt).toBeDefined(),
    20_000
  )
  await current.host.flushAllStreamedEvents({ trigger: 'quit' })
  await current.crashRestartHostFromDisk()
  setStructuredAgentSessionHost(current.host)
  const starts = current.starts.mock.calls.length
  expect(await current.restartOffers()).toHaveLength(1)

  Object.defineProperty(process, 'platform', { value: 'win32' })
  await nowRunning([])
  await continueStructuredAgentSessionsAtLaunch({
    ...structuredAgentSessionLaunchContinuationDeps(current.host, () => true)!,
    startedAt: 0,
    keptRunning: async () => new Set(),
    previousRunStartedAt: async () => undefined
  })
  expect(current.starts.mock.calls.length).toBe(starts)
  expect(await current.restartOffers()).toHaveLength(1)

  const dispatches = current.dispatch.mock.calls.length
  const clicked = current.host.restartResume.continueAfterRestart([CUT], 'click')
  await eventually(() => expect(current.dispatch.mock.calls.length).toBe(dispatches + 1))
  await current.settleAccepted(current.dispatch.mock.calls.at(-1)![0].clientMessageId, 'go-on')
  expect((await clicked).continued).toHaveLength(1)
})
