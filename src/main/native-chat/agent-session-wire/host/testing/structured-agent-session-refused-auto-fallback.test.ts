import { afterEach, expect, it, vi } from 'vitest'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_NOW as NOW,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import { createTestParams } from './structured-agent-session-create.test-fixture'
import { AgentSessionAcquisitionRefusal } from '../../providers/structured-agent-session-adapter-errors'
import { AgentSessionStartFailure } from '../../startup/structured-agent-session-start-failure'
import { AgentCliInstallationError } from '../../../agent-launch/agent-cli-installation-error'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { computeAgentSessionPayloadFingerprint } from '../../../../../shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import { acpAutoVersionFallbackAllowed } from '../../../../acp/launch/acp-launch-registry'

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
    hostDeps: {
      autoFallsBackToAsk: (sessionId) => sessionId === WORKER,
      autoVersionFallback: acpAutoVersionFallbackAllowed
    }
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

/** The refused message comes back to the person instead of reaching the agent. */
async function returnedToThePerson(current: QueuedMessageTestRig, text: string): Promise<void> {
  const { id, result } = sendToWorker(current, text)
  expect(await result).toMatchObject({ ok: true })
  await eventually(async () => {
    const page = await current.host.history({ sessionId: WORKER, direction: 'tail' })
    expect(
      page.ok &&
        page.page.queuedMessages?.some((card) => card.messageId === id && card.state === 'returned')
    ).toBe(true)
  })
  expect(deliveries(current, text)).toBe(0)
}

async function clearWorker(current: QueuedMessageTestRig): Promise<void> {
  const fields = { command: 'clear' }
  const cleared = await current.host.conversationCommand(QUEUED_RIG_CALLER, {
    envelope: {
      sessionId: WORKER,
      clientOperationId: hostTestOperationId(),
      expectedRuntimeFence: current.store.getRecord(WORKER)!.lease.runtimeFence,
      payloadFingerprint: computeAgentSessionPayloadFingerprint({
        method: 'agentSession.conversationCommand',
        sessionId: WORKER,
        fields
      })
    },
    command: 'clear'
  })
  expect(cleared).toMatchObject({ ok: true })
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
  await returnedToThePerson(current, 'my own message')
  expect(current.store.getRecord(WORKER)?.permissionMode).toBe('auto')
})

it("leaves Auto refused once the worker's started conversation was cleared", async () => {
  const current = await workerCreatedInAuto()
  expect(await sendToWorker(current, 'the brief').result).toMatchObject({ ok: true })
  await eventually(() => expect(deliveries(current, 'the brief')).toBe(1))

  // /clear empties the provider links but keeps the chat's Auto, now the person's to change.
  await current.quitRestartHostProcess()
  await clearWorker(current)
  expect(current.store.getRecord(WORKER)?.providerHandleChain).toEqual([])
  refuseAutoAsTheChildOpens(current)
  await returnedToThePerson(current, 'after clearing')
  expect(current.store.getRecord(WORKER)?.permissionMode).toBe('auto')
})

it('starts a worker in Ask only when its CLI predates the version that offers Auto', async () => {
  const current = await workerCreatedInAuto()
  // Too old for any mode: Ask would fail the same way, so the worker keeps Auto.
  current.failNextStart(
    AgentCliInstallationError.tooOld('copilot', { version: '1.0.87', minimumVersion: '1.0.88' })
  )
  await returnedToThePerson(current, 'before updating')
  expect(current.store.getRecord(WORKER)?.permissionMode).toBe('auto')

  // Handshake version below the 1.0.88 launch floor reporting Auto's 1.0.119 gate must still fail.
  current.failNextStart(
    AgentCliInstallationError.tooOld('copilot', { version: '1.0.87', minimumVersion: '1.0.119' })
  )
  await returnedToThePerson(current, 'below launch floor')
  expect(current.store.getRecord(WORKER)?.permissionMode).toBe('auto')

  // As Copilot's launch check does for Auto below 1.0.119, before anything spawns.
  current.failNextStart(
    AgentCliInstallationError.tooOld('copilot', { version: '1.0.100', minimumVersion: '1.0.119' })
  )
  expect(await sendToWorker(current, 'the brief').result).toMatchObject({ ok: true })
  await eventually(() => expect(deliveries(current, 'the brief')).toBe(1))
  expect(current.store.getRecord(WORKER)?.permissionMode).toBe('ask')
})
