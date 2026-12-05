import { afterEach, expect, it, vi } from 'vitest'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { HOST_TEST_NOW as NOW } from './structured-agent-session-host-test-data.test-fixture'
import { createTestParams } from './structured-agent-session-create.test-fixture'
import { AgentSessionAcquisitionRefusal } from '../../providers/structured-agent-session-adapter-errors'
import { AgentSessionStartFailure } from '../../startup/structured-agent-session-start-failure'
import { AgentCliInstallationError } from '../../../agent-launch/agent-cli-installation-error'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

const WORKER = 'session-worker'

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  vi.restoreAllMocks()
  await rig?.dispose()
  rig = undefined
})

/** A worker chat as worker-start makes one: created at rest in Auto, its agent never started. */
async function workerCreatedInAuto(): Promise<QueuedMessageTestRig> {
  const current = await createQueuedMessageTestRig({
    restartable: true,
    linksOnOpen: true,
    hostDeps: { autoFallsBackToAsk: (sessionId) => sessionId === WORKER }
  })
  rig = current
  expect(
    await current.host.create(QUEUED_RIG_CALLER, createTestParams(undefined, {}, WORKER))
  ).toMatchObject({ ok: true })
  await setPermission(current, 'auto')
  return current
}

function setPermission(current: QueuedMessageTestRig, permissionMode: string) {
  return current.store.replaceSessionOptions({
    sessionId: WORKER,
    fence: current.store.getRecord(WORKER)!.lease.runtimeFence,
    permissionMode,
    now: NOW
  })
}

/** agy checks Auto in its handshake: the child spawned, then its session turned Auto down. */
function refuseAutoAsTheChildOpens(current: QueuedMessageTestRig): void {
  vi.spyOn(current.adapter, 'open').mockRejectedValueOnce(
    new AgentSessionStartFailure(
      new AgentSessionAcquisitionRefusal(
        'the agent did not offer auto',
        'autoPermissionUnavailable'
      ),
      'never'
    )
  )
}

function sendToWorker(current: QueuedMessageTestRig, text: string) {
  return current.send(text, undefined, {
    sessionId: WORKER,
    fence: current.store.getRecord(WORKER)!.lease.runtimeFence
  })
}

function deliveries(current: QueuedMessageTestRig, text: string): number {
  return current.dispatch.mock.calls.filter(([input]) =>
    input.body.blocks.some((block) => block.type === 'text' && block.text === text)
  ).length
}

it("starts a worker's refused Auto again in Ask once, and leaves a person's later Auto refused", async () => {
  const current = await workerCreatedInAuto()
  refuseAutoAsTheChildOpens(current)
  expect(await sendToWorker(current, 'the brief').result).toMatchObject({ ok: true })
  await eventually(() => expect(deliveries(current, 'the brief')).toBe(1))
  expect(current.store.getRecord(WORKER)?.permissionMode).toBe('ask')

  // A person picks Auto in the started worker's chat; its next start is refused again.
  await current.crashRestartHostFromDisk()
  await setPermission(current, 'auto')
  refuseAutoAsTheChildOpens(current)
  const later = sendToWorker(current, 'my own message')
  expect(await later.result).toMatchObject({ ok: true })
  await eventually(async () => {
    const page = await current.host.history({ sessionId: WORKER, direction: 'tail' })
    expect(page.ok && page.page.queuedMessages?.some((card) => card.state === 'returned')).toBe(
      true
    )
  })
  expect(deliveries(current, 'my own message')).toBe(0)
  expect(current.store.getRecord(WORKER)?.permissionMode).toBe('auto')
})

it('starts a worker in Ask when its CLI predates the version that offers Auto', async () => {
  const current = await workerCreatedInAuto()
  // As Copilot's launch check does for Auto below 1.0.119, before anything spawns.
  current.failNextStart(
    AgentCliInstallationError.tooOld('copilot', { version: '1.0.100', minimumVersion: '1.0.119' })
  )
  expect(await sendToWorker(current, 'the brief').result).toMatchObject({ ok: true })
  await eventually(() => expect(deliveries(current, 'the brief')).toBe(1))
  expect(current.store.getRecord(WORKER)?.permissionMode).toBe('ask')
})
