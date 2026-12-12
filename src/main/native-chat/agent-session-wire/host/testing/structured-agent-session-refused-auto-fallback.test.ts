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
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../../../../shared/agent-launch/permissions/agent-chat-permission-mode-option-id'
import { agentSessionRefusalNotice } from '../../../../../shared/agent-session/failures/agent-session-refusal-notice'
import { firstStartFellBackToAsk } from '../../startup/structured-agent-session-refused-auto-fallback'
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
      autoVersionFallback: (agent, installed, minimum, sessionId) =>
        sessionId === WORKER && acpAutoVersionFallbackAllowed(agent, installed, minimum)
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

it('falls back to Ask in place for a regular chat first start, records a warning, and refuses live Auto picks when policy omits Auto', async () => {
  const current = await createQueuedMessageTestRig({
    restartable: true,
    linksOnOpen: true,
    hostDeps: {
      autoVersionFallback: (agent, installed, minimum, sessionId) =>
        sessionId === WORKER && acpAutoVersionFallbackAllowed(agent, installed, minimum)
    }
  })
  rig = current
  const chatId = 'session-regular-chat'
  expect(
    await current.host.create(QUEUED_RIG_CALLER, createTestParams(undefined, {}, chatId))
  ).toMatchObject({ ok: true })
  await current.store.replaceSessionOptions({
    sessionId: chatId,
    fence: current.store.getRecord(chatId)!.lease.runtimeFence,
    permissionMode: 'auto',
    now: NOW
  })
  const origOpen = current.adapter.open.bind(current.adapter)
  let openCalls = 0
  vi.spyOn(current.adapter, 'open').mockImplementation(async (input) => {
    openCalls += 1
    const opened = await origOpen(input)
    return { ...opened, permissionFallback: 'ask' }
  })
  current.adapter.permissionModePickRefused = (_id, mode) => mode === 'auto'

  expect(
    await current.send('hello on linux', undefined, {
      sessionId: chatId,
      fence: current.store.getRecord(chatId)!.lease.runtimeFence
    }).result
  ).toMatchObject({ ok: true })
  await eventually(() => expect(deliveries(current, 'hello on linux')).toBe(1))
  expect(openCalls).toBe(1)
  expect(current.store.getRecord(chatId)?.permissionMode).toBe('ask')
  expect(firstStartFellBackToAsk(await current.host.conversation(chatId))).toBe(true)

  const page = await current.host.history({ sessionId: chatId, direction: 'tail' })
  expect(page.ok).toBe(true)
  if (page.ok) {
    expect(
      page.page.items.some(
        (item) =>
          item.body.kind === 'status' &&
          item.body.tone === 'warning' &&
          item.body.text.includes("doesn't offer Approve for me") &&
          item.body.text.includes('Ask for approval')
      )
    ).toBe(true)
  }

  // Picking Auto on the running session whose policy omits Auto refuses immediately without saving Auto.
  const fence = current.store.getRecord(chatId)!.lease.runtimeFence
  const fields = { key: AGENT_CHAT_PERMISSION_MODE_OPTION_ID, value: 'auto' }
  const picked = await current.host.setOption(QUEUED_RIG_CALLER, {
    envelope: {
      sessionId: chatId,
      clientOperationId: hostTestOperationId(),
      expectedRuntimeFence: fence,
      payloadFingerprint: computeAgentSessionPayloadFingerprint({
        method: 'agentSession.setOption',
        sessionId: chatId,
        fields
      })
    },
    ...fields
  })
  expect(picked).toMatchObject({
    ok: false,
    refusal: {
      code: 'agent_session_operation_invalid',
      details: { reason: 'autoPermissionUnavailable', agent: 'codex' }
    }
  })
  if (!picked.ok) {
    // Wire normalization must retain `details.agent` so desktop/mobile toasts name the agent.
    expect(agentSessionRefusalNotice(picked.refusal, 'option')).toContain(
      "Codex doesn't offer Approve for me"
    )
  }
  expect(current.store.getRecord(chatId)?.permissionMode).toBe('ask')
})

it('preserves a concurrent permission pick during handshake fallback and keeps handle chain empty if fallback persist fails', async () => {
  const current = await createQueuedMessageTestRig({
    restartable: true,
    linksOnOpen: true
  })
  rig = current

  // 1. Concurrent pick during open() supersedes the handshake fallback without refusing start.
  const pickedChat = 'session-concurrent-pick'
  expect(
    await current.host.create(QUEUED_RIG_CALLER, createTestParams(undefined, {}, pickedChat))
  ).toMatchObject({ ok: true })
  await current.store.replaceSessionOptions({
    sessionId: pickedChat,
    fence: current.store.getRecord(pickedChat)!.lease.runtimeFence,
    permissionMode: 'auto',
    now: NOW
  })
  const origOpen = current.adapter.open.bind(current.adapter)
  vi.spyOn(current.adapter, 'open').mockImplementationOnce(async (input) => {
    const opened = await origOpen(input)
    await current.store.replaceSessionOptions({
      sessionId: pickedChat,
      fence: current.store.getRecord(pickedChat)!.lease.runtimeFence,
      permissionMode: 'full-access',
      now: NOW
    })
    return { ...opened, permissionFallback: 'ask' }
  })
  expect(
    await current.send('concurrent pick', undefined, {
      sessionId: pickedChat,
      fence: current.store.getRecord(pickedChat)!.lease.runtimeFence
    }).result
  ).toMatchObject({ ok: true })
  await eventually(() => expect(deliveries(current, 'concurrent pick')).toBe(1))
  expect(current.store.getRecord(pickedChat)?.permissionMode).toBe('full-access')
  const pickedHistory = await current.host.history({ sessionId: pickedChat, direction: 'tail' })
  expect(pickedHistory.ok).toBe(true)
  if (pickedHistory.ok) {
    expect(
      pickedHistory.page.items.some(
        (item) =>
          item.body.kind === 'status' && item.body.text.includes("doesn't offer Approve for me")
      )
    ).toBe(false)
  }

  // 2. If lowering Auto to Ask fails, start refuses before recording a provider handle so Auto is not stranded.
  const failedPersistChat = 'session-failed-persist'
  expect(
    await current.host.create(QUEUED_RIG_CALLER, createTestParams(undefined, {}, failedPersistChat))
  ).toMatchObject({ ok: true })
  await current.store.replaceSessionOptions({
    sessionId: failedPersistChat,
    fence: current.store.getRecord(failedPersistChat)!.lease.runtimeFence,
    permissionMode: 'auto',
    now: NOW
  })
  vi.spyOn(current.adapter, 'open').mockImplementationOnce(async (input) => {
    const opened = await origOpen(input)
    return { ...opened, permissionFallback: 'ask' }
  })
  const origReplace = current.store.replaceSessionOptions.bind(current.store)
  vi.spyOn(current.store, 'replaceSessionOptions').mockImplementationOnce(async (args) => {
    if (
      args.sessionId === failedPersistChat &&
      'permissionMode' in args &&
      args.permissionMode === 'ask'
    ) {
      throw new Error('disk full')
    }
    return origReplace(args)
  })
  const { id, result } = current.send('persist failure', undefined, {
    sessionId: failedPersistChat,
    fence: current.store.getRecord(failedPersistChat)!.lease.runtimeFence
  })
  expect(await result).toMatchObject({ ok: true })
  await eventually(async () => {
    const page = await current.host.history({ sessionId: failedPersistChat, direction: 'tail' })
    expect(
      page.ok &&
        page.page.queuedMessages?.some((card) => card.messageId === id && card.state === 'returned')
    ).toBe(true)
  })
  expect(current.store.getRecord(failedPersistChat)?.providerHandleChain).toEqual([])
  expect(current.store.getRecord(failedPersistChat)?.permissionMode).toBe('auto')
})
