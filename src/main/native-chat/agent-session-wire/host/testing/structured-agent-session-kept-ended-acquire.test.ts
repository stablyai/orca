import { afterEach, expect, it } from 'vitest'
import { codexKeptLaunchOutgrown } from '../../../../codex/app-server/codex-app-server-relay'
import {
  attached,
  reattachedChildren
} from '../../../../provider-relay/provider-relay-attached-agents'
import type { RelayedProviderChild } from '../../../../provider-relay/relayed-provider-child'
import type { StructuredAgentSessionHostDeps } from '../structured-agent-session-host-types'
import { StructuredAgentSessionInputNotAdmitted } from '../../delivery/structured-agent-session-input-admission'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION as SESSION
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import {
  eventually,
  KEPT_ENDED_GENERATION
} from './structured-agent-session-queued-message-rig-provider.test-fixture'

let rig: QueuedMessageTestRig

const { platform } = process

afterEach(async () => {
  Object.defineProperty(process, 'platform', { value: platform })
  attached.clear()
  await rig.dispose()
})

// A kept agent that ended while Orca was closed is handed back once, to replay its output: the send
// waiting on it never reached it, so a fresh agent takes it exactly once, after that output.
it('hands a send queued on an ended kept agent to a fresh agent once, after its output', async () => {
  rig = await createQueuedMessageTestRig({ endedBeforeAcquire: true, restartable: true })
  const session = () => rig.host.collaboratorsForTests().sessions.get(SESSION)
  const dispatchedTo: (string | null | undefined)[] = []
  rig.dispatch.mockImplementation(async () => {
    dispatchedTo.push(session()?.child?.generation)
    return { state: 'admitted' as const }
  })
  const { id, result } = rig.send('after the restart')
  await result
  await eventually(() => expect(session()?.child?.phase).toBe('ready'))
  expect(session()?.child?.generation).toBe(KEPT_ENDED_GENERATION)
  const replayed = { provider: 'orca' as const, clientMessageId: 'replayed-output' }
  rig.providerEvents().appendLifecycleBatch!(
    'replayed-output',
    [
      {
        kind: 'item',
        identity: replayed,
        body: {
          kind: 'message',
          role: 'assistant',
          blocks: [{ type: 'text', text: 'finished while closed' }]
        },
        turnScope: AGENT_JOURNAL_THREAD_SCOPE
      }
    ],
    { lifecycle: true }
  )
  const { fence } = session()!.child!
  await rig.host.handleAdapterEvent({
    type: 'ended',
    sessionId: SESSION,
    cause: 'unexpected-exit',
    reason: 'kept agent had exited',
    fence,
    acquisitionGeneration: KEPT_ENDED_GENERATION,
    observedAt: HOST_TEST_NOW,
    endedBeforeAcquire: true
  })
  await eventually(async () => expect((await rig.submission(id))?.handedOverAt).toBeDefined())
  await eventually(() => expect(dispatchedTo).toEqual(['generation-1']))
  expect(rig.starts).toHaveBeenCalledTimes(2)
  expect((await rig.submission(id))?.rejection).toBeUndefined()
})

it('hands a send made while an exited agent drains its output to a fresh agent once', async () => {
  rig = await createQueuedMessageTestRig({ restartable: true })
  const child = () => rig.host.collaboratorsForTests().sessions.get(SESSION)?.child
  await rig.settleAccepted(await rig.workingSend(), 'one')
  const exited = child()!
  rig.providerEvents().observeRootExit!()
  const dispatchedTo: unknown[] = []
  rig.dispatch.mockImplementation(async () => {
    dispatchedTo.push(child())
    return { state: 'admitted' as const }
  })
  await rig.send('and then?').result
  await eventually(() =>
    expect(rig.host.collaboratorsForTests().conversationDelivery.loop.isRunning(SESSION)).toBe(
      false
    )
  )
  expect(dispatchedTo).toEqual([])
  await rig.host.handleAdapterEvent({
    type: 'ended',
    sessionId: SESSION,
    cause: 'unexpected-exit',
    reason: 'agent exited',
    fence: exited.fence,
    acquisitionGeneration: exited.generation!,
    observedAt: HOST_TEST_NOW
  })
  await eventually(() => expect(dispatchedTo).toHaveLength(1))
  expect(dispatchedTo[0]).not.toBe(exited)
  expect(rig.starts).toHaveBeenCalledTimes(2)
})

it('keeps an outgrown kept agent that starts work of its own as a send is about to replace it', async () => {
  rig = await createQueuedMessageTestRig({ agent: 'claude', restartable: true })
  await rig.settleAccepted(await rig.workingSend(), 'one')
  await eventually(() =>
    expect(rig.host.collaboratorsForTests().conversationDelivery.loop.isRunning(SESSION)).toBe(
      false
    )
  )
  const child = () => rig.host.collaboratorsForTests().sessions.get(SESSION)?.child
  const kept = child()
  let checks = 0
  // Its replay is acked while the send waits; its own turn opens after the last look at its work.
  rig.host.deps.adapter.keptLaunchOutgrown = async (_id, _outdated, owesWork) => {
    checks += 1
    if (await owesWork()) {
      return false
    }
    if (checks <= 2) {
      return 'pending'
    }
    if (checks === 4) {
      rig
        .providerEvents()
        .appendItem(
          { provider: 'claude', sessionId: 'kept', uuid: 'woke-itself' },
          { kind: 'turn', turnId: 'woke-itself', state: 'running' },
          { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
        )
    }
    return true
  }
  const admittedTo: unknown[] = []
  rig.dispatch.mockImplementation(async (input) => {
    const admission = await input.admitFreshInput!(
      () => ({ kind: 'sent', response: Promise.resolve() }),
      input.signal,
      'steer'
    )
    if (admission.kind === 'acquire') {
      throw new StructuredAgentSessionInputNotAdmitted(undefined, admission.reason)
    }
    admittedTo.push(child())
    return { state: 'admitted' as const }
  })
  await rig.send('and then?').result
  await eventually(() => expect(admittedTo).toHaveLength(1))
  expect(admittedTo[0]).toBe(kept)
  expect(child()?.close).toBeUndefined()
  expect(rig.closeSession).not.toHaveBeenCalled()
  expect(rig.starts).toHaveBeenCalledTimes(1)
  expect(checks).toBeGreaterThanOrEqual(4)
})

/** A chat in a bot's home; a worker there is launched without the bot's opening text. */
const openedAs = (role: 'bot' | 'worker') => ({
  plan: async () => null,
  launchedInstructions: () => (role === 'bot' ? { key: 'rules', rebuilt: false } : null)
})

/** A bot's chat at rest whose own Codex was kept from the last run of Orca, its output read. */
async function keptBotRig(hostDeps: Partial<StructuredAgentSessionHostDeps> = {}) {
  rig = await createQueuedMessageTestRig({
    restartable: true,
    hostDeps: { turnContext: openedAs('bot'), ...hostDeps }
  })
  const current = rig
  await current.settleAccepted(await current.workingSend(), 'one')
  const relay = { unread: false }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the checks read only these members of the relayed child.
  const child = {
    exited: null,
    attachResult: { launchNote: 'tools=none' },
    replayAcked: () => !relay.unread,
    settle: async () => {},
    scheduleReplayAck: () => {}
  } as unknown as RelayedProviderChild
  attached.set(SESSION, child)
  reattachedChildren.add(child)
  const outgrown = codexKeptLaunchOutgrown(child, 'none')
  const { adapter } = current.host.deps
  adapter.keptLaunchOutgrown = (_id, outdated, owes) =>
    attached.has(SESSION) ? outgrown(outdated, owes) : undefined
  current.closeSession.mockImplementation(async () => attached.delete(SESSION) || true)
  const send = async (text: string) => {
    const { id, result } = current.send(text)
    await result
    const { loop } = current.host.collaboratorsForTests().conversationDelivery
    await eventually(() => expect(loop.isRunning(SESSION)).toBe(false))
    return id
  }
  return { current, relay, adapter, send }
}

const row = (uuid: string) => ({ provider: 'orca' as const, clientMessageId: uuid })
const scope = { turnScope: AGENT_JOURNAL_THREAD_SCOPE }

it.skipIf(process.platform === 'win32')(
  "replaces a bot's kept agent once, at the first message after a restart",
  async () => {
    const { current, send } = await keptBotRig()
    await current.settleAccepted(await send('first'), 'two')
    expect(current.starts).toHaveBeenCalledTimes(2)
    await send('second')
    expect(current.dispatch).toHaveBeenCalledTimes(3)
    expect(current.starts).toHaveBeenCalledTimes(2)
    expect(current.closeSession).toHaveBeenCalledTimes(1)
  }
)

type Kept = Awaited<ReturnType<typeof keptBotRig>>
const working =
  (kind: 'command' | 'agent') =>
  ({ current }: Kept): void =>
    current.host.publishChildWorkEvidence(SESSION, [
      {
        type: 'live',
        observedAt: 1,
        child: {
          handle: { idKind: 'task_id', id: 'bg' },
          kind,
          residency: 'background',
          state: 'working',
          stoppable: true
        }
      }
    ])

// Replacing any of these would cut work, or lose a conversation nothing saved.
it.each<[string, Partial<StructuredAgentSessionHostDeps>, ((kept: Kept) => void)?]>([
  [
    'a turn',
    {},
    ({ current }) =>
      current
        .providerEvents()
        .appendItem(row('turn'), { kind: 'turn', turnId: 'turn', state: 'running' }, scope)
  ],
  ['a background command', {}, working('command')],
  ['a background helper', {}, working('agent')],
  [
    'an open question',
    {},
    ({ current }) =>
      current.providerEvents().appendItem(
        row('ask'),
        {
          kind: 'approval',
          title: 'Run command?',
          detail: null,
          options: [{ id: 'yes', label: 'Allow' }],
          resolution: {
            state: 'pending',
            selectedOptionId: null,
            resolvedBy: null,
            resolvedAt: null
          }
        },
        scope
      )
  ],
  ['a message it holds', {}, ({ adapter }) => void (adapter.holdsDispatch = () => true)],
  [
    'an active goal',
    {},
    ({ current }) =>
      current.providerEvents().appendItem(
        row('goal'),
        {
          kind: 'status',
          text: 'Goal set',
          threadGoal: {
            state: 'set',
            goal: {
              objective: 'Ship it',
              status: 'active',
              tokenBudget: null,
              tokensUsed: 0,
              timeUsedSeconds: 0,
              createdAt: 1,
              updatedAt: 1
            }
          }
        },
        scope
      )
  ],
  ['unread output', {}, ({ relay }) => void (relay.unread = true)],
  [
    'a wakeup it set',
    {},
    ({ current }) =>
      current
        .providerEvents()
        .appendItem(
          row('wake'),
          { kind: 'tool-call', name: 'ScheduleWakeup', input: {}, state: 'completed' },
          scope
        )
  ],
  ['a job its tools left running', { readDetachedJobs: async () => 'running' }],
  ['an unsaved chat', { ephemeralSession: () => true }],
  ["a worker in the bot's home", { turnContext: openedAs('worker') }],
  [
    'Windows, where a left job goes unseen',
    {},
    () => void Object.defineProperty(process, 'platform', { value: 'win32' })
  ]
])("keeps a bot's agent over a restart with %s", async (_name, hostDeps, arrange) => {
  const kept = await keptBotRig(hostDeps)
  arrange?.(kept)
  await kept.current.host.flushStreamedEvents(SESSION)
  await kept.send('after the restart')
  expect(kept.current.closeSession).not.toHaveBeenCalled()
  expect(kept.current.starts).toHaveBeenCalledTimes(1)
})
