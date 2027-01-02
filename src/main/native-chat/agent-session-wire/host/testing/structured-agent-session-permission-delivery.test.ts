import { setAgentFullAccessPolicy } from '#shared/agent-launch/permissions/agent-full-access-policy'
import { expect, it } from 'vitest'
import type { AgentChatPermissionChoice } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import { agentSessionProviderHandleKey } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import type { AgentChildWorkView } from '#shared/agent-status/child-work/agent-status-child-work-view'
import { MUSE_MSP_AGENT } from '../../../../muse/muse-msp-agent-definition'
import { structuredAgentsDeclaringNothing } from '../../providers/testing/structured-agent-session-adapter-router.test-fixture'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION as SESSION,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import { batchRequest, openBatchTurn } from './structured-agent-session-queue-batch.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

type PermissionRigConfig = {
  initialMode?: AgentChatPermissionChoice
  holdsDispatch?: () => boolean
  unverifiable?: () => boolean
  readChildWork?: () => AgentChildWorkView[]
}

async function createAskSplitRig(cfg: PermissionRigConfig = {}) {
  let childMode: AgentChatPermissionChoice = cfg.initialMode ?? 'ask'
  const rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    ...(cfg.readChildWork
      ? {
          hostDeps: {
            statusSink: {
              publish: () => {},
              forget: () => {},
              readChildWork: cfg.readChildWork,
              readChildWorkHandles: () => new Set()
            }
          }
        }
      : {}),
    wrapAdapter: (base) => ({
      ...base,
      acquire: async (input) => {
        childMode = input.permissionMode ?? 'ask'
        return base.acquire(input)
      },
      permissionModeRequiresAcquisition: (_id, mode) => (mode === 'ask') !== (childMode === 'ask'),
      settlePermissionTransition: async () => true,
      settlesPermissionTransition: () => false,
      ...(cfg.holdsDispatch ? { holdsDispatch: cfg.holdsDispatch } : {}),
      ...(cfg.unverifiable ? { permissionReplacementUnverifiable: cfg.unverifiable } : {})
    })
  })
  return { rig, mode: () => childMode }
}

async function setPermission(
  rig: Awaited<ReturnType<typeof createQueuedMessageTestRig>>,
  permissionMode: AgentChatPermissionChoice,
  now: number
) {
  await rig.store.replaceSessionOptions({
    sessionId: SESSION,
    fence: rig.store.getConversation(SESSION)!.currentFence,
    permissionMode,
    now
  })
}

async function expectReturnedUnsent(
  rig: Awaited<ReturnType<typeof createQueuedMessageTestRig>>,
  clientMessageId: string
) {
  const journal = rig.host.collaboratorsForTests().sessions.get(SESSION)!.journal
  await eventually(async () => {
    const sub = await journal.reads.submission(clientMessageId)
    expect(sub?.dispatchState).toBe('rejected')
    expect(sub?.rejection).toMatchObject({ kind: 'notDelivered', neverReachedAgent: true })
  })
}

it('hands back Send All unsent immediately when an incompatible mode change occurs during a running turn', async () => {
  let holding = false
  const { rig } = await createAskSplitRig({ holdsDispatch: () => holding })
  try {
    const finish = await openBatchTurn(rig, 'running-turn')
    holding = true
    rig.closeSession.mockClear()
    expect(await rig.send('Queued 1', 'queue-if-active').result).toMatchObject({
      ok: true,
      value: { queued: {} }
    })
    expect(await rig.send('Queued 2', 'queue-if-active').result).toMatchObject({
      ok: true,
      value: { queued: {} }
    })
    const history = await rig.host.history({ sessionId: SESSION, direction: 'tail' })
    const cards = history.ok ? (history.page.queuedMessages ?? []) : []

    await setPermission(rig, 'auto', 1_700_000_000_001)
    const batchId = hostTestOperationId()
    const sentAll = await batchRequest(
      rig,
      {
        revision: cards[0]!.batchRevision!,
        messageIds: cards.map((c) => c.messageId),
        liveTurnId: 'running-turn'
      },
      batchId
    )()
    expect(sentAll).toMatchObject({ ok: true })
    await expectReturnedUnsent(rig, batchId)
    expect(rig.closeSession).not.toHaveBeenCalled()
    holding = false
    await finish()
  } finally {
    await rig.dispose()
  }
})

it('does not wait behind a subagent when adapter runningPermissionMode already matches the picked mode', async () => {
  let running: AgentChatPermissionChoice = 'ask'
  let liveViews: AgentChildWorkView[] = []
  const rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    hostDeps: {
      statusSink: {
        publish: () => {},
        forget: () => {},
        readChildWork: () => liveViews,
        readChildWorkHandles: () => new Set(liveViews.map((v) => v.id))
      }
    },
    wrapAdapter: (base) => ({
      ...base,
      runningPermissionMode: () => running,
      applyPermissionMode: async ({ mode }) => {
        running = mode
      }
    })
  })
  try {
    await setPermission(rig, 'ask', 1_700_000_000_000)
    await rig.settleAccepted(await rig.workingSend(), 'first')
    rig.closeSession.mockClear()
    liveViews = [
      {
        id: 'zcode-sub-1',
        kind: 'agent',
        state: 'working',
        membership: 'live',
        firstObservedAt: 1,
        observedAt: 1,
        stoppable: true,
        invocation: { invocationId: 'inv-z1', generation: 1 }
      }
    ]
    rig.host.publishChildWorkEvidence(SESSION, [
      {
        type: 'live',
        observedAt: 1,
        child: {
          handle: { idKind: 'task_id', id: 'zcode-sub-1' },
          kind: 'agent',
          residency: 'background',
          state: 'working',
          stoppable: true
        }
      }
    ])
    running = 'accept-edits'
    await setPermission(rig, 'accept-edits', 1_700_000_000_001)
    const sent = rig.send('Deliver without waiting')
    expect(await sent.result).toMatchObject({ ok: true })
    await eventually(() =>
      expect(rig.dispatch.mock.calls.some(([c]) => c.clientMessageId === sent.id)).toBe(true)
    )
    expect(rig.closeSession).not.toHaveBeenCalled()
  } finally {
    await rig.dispose()
  }
})

it('refuses a person send unsent when an idle permission-mode restart loses the previous conversation', async () => {
  let childMode: AgentChatPermissionChoice = 'ask'
  let loseNextRestore = false
  const firstHandle = {
    transport: 'muse-msp' as const,
    agent: 'muse' as const,
    nativeId: 'muse-s1'
  }
  const secondHandle = {
    transport: 'muse-msp' as const,
    agent: 'muse' as const,
    nativeId: 'muse-s2'
  }
  const rig = await createQueuedMessageTestRig({
    restartable: true,
    linksOnOpen: true,
    attach: {
      provider: 'muse',
      agent: 'muse',
      providerHandle: undefined,
      accountHome: { variable: 'XDG_DATA_HOME', path: '/private-fixture/muse' }
    },
    hostDeps: { agents: structuredAgentsDeclaringNothing([MUSE_MSP_AGENT]) },
    wrapAdapter: (base) => ({
      ...base,
      acquire: async (input) => {
        childMode = input.permissionMode ?? 'ask'
        return base.acquire(input)
      },
      permissionModeRequiresAcquisition: (_id, mode) => (mode === 'ask') !== (childMode === 'ask'),
      open: async (input) => {
        const res = await base.open(input)
        return {
          ...res,
          link: loseNextRestore
            ? {
                linkId: `link-lost-${input.fence}`,
                handle: secondHandle,
                origin: 'created' as const,
                mintedAtFence: input.fence,
                observedAt: 1_700_000_000_010,
                replaces: {
                  key: agentSessionProviderHandleKey(firstHandle),
                  reason: 'restore-failed' as const,
                  replacedAt: 1_700_000_000_010
                }
              }
            : {
                linkId: `link-first-${input.fence}`,
                handle: firstHandle,
                origin: 'created' as const,
                mintedAtFence: input.fence,
                observedAt: 1_700_000_000_000
              }
        }
      }
    })
  })
  try {
    const finish = await openBatchTurn(rig, 'p:muse-s1:turn-1')
    await finish()
    loseNextRestore = true
    await setPermission(rig, 'auto', 1_700_000_000_001)
    const sent = rig.send('Do not send into blank session')
    expect(await sent.result).toMatchObject({ ok: true })
    await expectReturnedUnsent(rig, sent.id)
    expect(rig.dispatch.mock.calls.some(([c]) => c.clientMessageId === sent.id)).toBe(false)
  } finally {
    await rig.dispose()
  }
})

it('hands back a message unsent instead of replacing when permission replacement is unverifiable', async () => {
  let unverifiable = false
  const { rig } = await createAskSplitRig({ initialMode: 'auto', unverifiable: () => unverifiable })
  try {
    await setPermission(rig, 'auto', 1_700_000_000_000)
    await rig.settleAccepted(await rig.workingSend(), 'first')
    rig.closeSession.mockClear()
    unverifiable = true
    await setPermission(rig, 'ask', 1_700_000_000_001)
    const sent = rig.send('Cannot verify idle')
    expect(await sent.result).toMatchObject({ ok: true })
    await expectReturnedUnsent(rig, sent.id)
    expect(rig.closeSession).not.toHaveBeenCalled()
  } finally {
    await rig.dispose()
  }
})

it('holds permission replacement while a finished background task still owes a follow-up turn', async () => {
  let liveViews: AgentChildWorkView[] = []
  const { rig, mode } = await createAskSplitRig({
    initialMode: 'auto',
    readChildWork: () => liveViews
  })
  try {
    await setPermission(rig, 'auto', 1_700_000_000_000)
    await rig.settleAccepted(await rig.workingSend(), 'first')
    rig.closeSession.mockClear()
    const initialChild = rig.host.collaboratorsForTests().sessions.get(SESSION)?.child
    liveViews = [
      {
        id: 'bg-done-1',
        kind: 'agent',
        state: 'done',
        membership: 'settled',
        outcome: 'succeeded',
        firstObservedAt: HOST_TEST_NOW,
        observedAt: HOST_TEST_NOW + 5_000,
        settledAt: HOST_TEST_NOW + 5_000,
        stoppable: false,
        invocation: { invocationId: 'inv-done-1', generation: 1 }
      }
    ]
    await setPermission(rig, 'ask', 1_700_000_000_001)
    const held = rig.send('Wait for owed follow-up')
    expect(await held.result).toMatchObject({ ok: true })
    await eventually(() =>
      expect(rig.host.collaboratorsForTests().conversationDelivery.loop.isRunning(SESSION)).toBe(
        false
      )
    )
    await rig.host.serialize(SESSION, async () => {})
    expect(rig.closeSession).not.toHaveBeenCalled()
    expect(rig.host.collaboratorsForTests().sessions.get(SESSION)?.child).toBe(initialChild)

    await rig.journal().appendItem(
      { provider: 'claude', sessionId: SESSION, uuid: 'follow-up-turn' },
      {
        kind: 'turn',
        turnId: 'follow-up-turn',
        startedAt: HOST_TEST_NOW + 5_500,
        completedAt: HOST_TEST_NOW + 6_000,
        state: 'completed',
        outcome: 'success'
      },
      {
        fence: rig.store.getConversation(SESSION)!.currentFence,
        turnScope: AGENT_JOURNAL_THREAD_SCOPE
      }
    )
    await eventually(() =>
      expect(rig.dispatch.mock.calls.some(([c]) => c.clientMessageId === held.id)).toBe(true)
    )
    expect(rig.closeSession).toHaveBeenCalledTimes(1)
    expect(mode()).toBe('ask')
  } finally {
    await rig.dispose()
  }
})

async function startIdleModelWrite() {
  const modelWrite = Promise.withResolvers<void>()
  const writes: string[] = []
  const rig = await createQueuedMessageTestRig({
    agent: 'claude',
    readOptions: async () => ({ models: [], current: {} }),
    wrapAdapter: (base) => ({
      ...base,
      canSetOptionWhileIdle: () => true,
      setOption: async ({ key, value }) => {
        writes.push(`${key}=${value}`)
        if (key === 'model') {
          await modelWrite.promise
        }
        if (value === 'rejected') {
          throw new Error('provider rejected the option')
        }
      }
    })
  })
  await rig.settleAccepted(await rig.workingSend(), 'first')
  const pick = async (key: string, value: string) => {
    const envelope = rig.envelope({ key, value }, 'agentSession.setOption', hostTestOperationId())
    const picked = await rig.host.mutations.setOption(QUEUED_RIG_CALLER, { envelope, key, value })
    expect(picked).toMatchObject({ ok: true })
  }
  await pick('model', 'model-a')
  await eventually(() => expect(writes).toEqual(['model=model-a']))
  return { rig, writes, pick, releaseModelWrite: modelWrite.resolve }
}

it('applies every option key picked while an earlier idle option write is still running', async () => {
  const { rig, writes, pick, releaseModelWrite } = await startIdleModelWrite()
  try {
    await pick('effort', 'high')
    await pick('model', 'model-b')
    await pick('model', 'model-c')
    const optionsRead = rig.host.mutations.readOptions(SESSION)
    releaseModelWrite()
    await optionsRead
    expect(writes).toEqual(['model=model-a', 'effort=high', 'model=model-c'])
  } finally {
    releaseModelWrite()
    await rig.dispose()
  }
})

it('still publishes the applied model when the next idle option write fails', async () => {
  const { rig, writes, pick, releaseModelWrite } = await startIdleModelWrite()
  try {
    await pick('effort', 'rejected')
    let publications = 0
    rig.host.observeJournalPublications(SESSION, () => {
      publications += 1
    })
    const optionsRead = rig.host.mutations.readOptions(SESSION)
    releaseModelWrite()
    await optionsRead
    expect(writes).toEqual(['model=model-a', 'effort=rejected'])
    expect(publications).toBe(1)
  } finally {
    releaseModelWrite()
    await rig.dispose()
  }
})

it('uses Ask when a team rule blocks Full access while the handover is saved', async () => {
  const rig = await createQueuedMessageTestRig({
    wrapAdapter: (base) => ({ ...base, permissionModeRequiresAcquisition: () => false })
  })
  try {
    await setPermission(rig, 'full-access', HOST_TEST_NOW + 1)
    const writes: AgentChatPermissionChoice[] = []
    rig.dispatch.mockImplementationOnce(async ({ admitFreshInput }) => {
      await admitFreshInput!((mode) => {
        queueMicrotask(() => setAgentFullAccessPolicy(() => true))
        return { kind: 'write', send: async () => writes.push(mode) }
      })
      return { state: 'admitted' }
    })
    const id = await rig.workingSend()
    await eventually(async () => expect(writes).toEqual(['ask']))
    await rig.settleAccepted(id, 'safe')
  } finally {
    setAgentFullAccessPolicy(() => false)
    await rig.dispose()
  }
})
