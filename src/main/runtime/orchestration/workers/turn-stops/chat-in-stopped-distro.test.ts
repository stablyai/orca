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

const SESSION = testOrcaSessionId('6a7b8c9d-1e2f-4a3b-8c4d-5e6f7a8b9c0d')
const MAILBOX = `orca_session_id:${SESSION}`

const list = vi.hoisted(() => vi.fn(async (): Promise<string[]> => []))
vi.mock('../../../../wsl/discovery/distro-catalog', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroCatalog>()),
  listRunningWslDistrosAsync: (options: object) => resolveRunningWslDistros(list, options)
}))

const { platform } = process
let db: OrchestrationDb | undefined
let rig: QueuedMessageTestRig | undefined

afterEach(async () => {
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

async function chatIn(distro: string) {
  const current = await createQueuedMessageTestRig({
    sessionId: SESSION,
    restartable: true,
    recoveryCapsule: true,
    location: { ...HOST_TEST_LOCATION, wslDistro: distro }
  })
  rig = current
  setStructuredAgentSessionHost(current.host)
  await current.store.setSessionTabVisibility(SESSION, true)
  await eventually(() =>
    expect(current.host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
  )
  return current
}

it.each(['agent running', 'agent at rest'])(
  'keeps agent mail unread while the distro is stopped, then delivers it once (%s)',
  async (agent) => {
    const distro = agent.replaceAll(' ', '-')
    const current = await chatIn(distro)
    if (agent === 'agent at rest') {
      await current.host.serialize(SESSION, () =>
        current.host
          .collaboratorsForTests()
          .lifetime.stopAgent(SESSION, { cause: 'evict', resting: true })
      )
    }
    const starts = current.starts.mock.calls.length
    const database = new OrchestrationDb(':memory:')
    db = database
    const delivery = new OrchestrationStructuredMailboxPointerDelivery({
      getDb: () => database,
      getMessageWaiters: () => undefined,
      resolveStructuredTarget: () => ({ sessionId: SESSION, dispatchId: null }),
      getCliCommand: () => 'orca',
      senderSnapshot: () => ({ name: 'Other', agent: null }),
      host: createStructuredMailboxPointerHost()
    })
    const pass = () =>
      new Promise<void>((resolve) => delivery.deliverForHandle(MAILBOX, undefined, resolve))
    Object.defineProperty(process, 'platform', { value: 'win32' })

    if (agent === 'agent running') {
      // No answer about the distro counts as stopped.
      list.mockRejectedValueOnce(new Error('wsl.exe did not answer'))
    }
    database.messages.insertMessage({
      from: 'term_other',
      to: MAILBOX,
      subject: 'Handoff',
      body: 'Please continue',
      type: 'handoff'
    })
    await pass()
    await nowRunning([])
    await pass()
    expect(current.starts.mock.calls.length).toBe(starts)
    expect(current.dispatch).not.toHaveBeenCalled()
    expect(await current.drafts()).toEqual([])
    expect(database.structuredMailSends.getStructuredMailSends(MAILBOX)).toEqual([])

    const hold = chatMailHold((await readStructuredMailAdmitFacts(SESSION))!)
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

it('leaves a chat the restart cut to a click while its distro is stopped', async () => {
  const current = await chatIn('cut-by-restart')
  await current.workingSend()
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
  const clicked = current.host.restartResume.continueAfterRestart([SESSION], 'click')
  await eventually(() => expect(current.dispatch.mock.calls.length).toBe(dispatches + 1))
  await current.settleAccepted(current.dispatch.mock.calls.at(-1)![0].clientMessageId, 'go-on')
  expect((await clicked).continued).toHaveLength(1)
})
