import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION } from '../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import { savedStructuredAgentSessionStatus } from '../../observations/structured-agent-session-saved-status'
import { claudeAndCodexDeclared } from '../../providers/testing/structured-agent-session-adapter-router.test-fixture'
import { StructuredAgentRegistry } from '../../providers/structured-agent-registry'
import type { StructuredAgentSessionAdapter } from '../../providers/structured-agent-session-adapter'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD,
  hostTestMessage,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { stageTarget } from './structured-agent-session-staged-target.test-fixture'

const gate = vi.hoisted(() => ({ released: true }))
vi.mock(
  '../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release',
  () => ({ isAgentSessionProviderSwitchReleased: () => gate.released })
)

const claudeHome = { variable: 'CLAUDE_CONFIG_DIR', path: '/private-fixture/claude' } as const
const codexHome = { variable: 'CODEX_HOME', path: '/private-fixture/codex' } as const
const antigravityHome = { variable: 'CODEX_HOME', path: '/private-fixture/antigravity' } as const
const AGY_PICK = { agent: 'antigravity', options: { model: 'gemini-4-neon-medium' } } as const

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  gate.released = true
  vi.restoreAllMocks()
  await rig?.dispose()
  rig = undefined
})

function agentsWithAntigravity() {
  const base = claudeAndCodexDeclared()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: capabilities requiring adapter methods are stripped below.
  const noop = {} as StructuredAgentSessionAdapter
  const stripAdapterCaps = (def: NonNullable<ReturnType<typeof base.definition>>) => ({
    ...def,
    capabilities: {
      ...def.capabilities,
      fork: undefined,
      compact: false,
      threadGoal: false,
      rewind: false
    }
  })
  return new StructuredAgentRegistry([
    { definition: stripAdapterCaps(base.definition('claude')!), adapter: noop },
    { definition: stripAdapterCaps(base.definition('codex')!), adapter: noop },
    {
      definition: { ...stripAdapterCaps(base.definition('codex')!), agent: 'antigravity' },
      adapter: noop
    }
  ])
}

async function createRig(
  overrides: Parameters<typeof createQueuedMessageTestRig>[0] = {}
): Promise<QueuedMessageTestRig> {
  const { hostDeps, ...rest } = overrides
  rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    ...rest,
    hostDeps: {
      agents: agentsWithAntigravity(),
      isProviderSwitchReleased: () => gate.released,
      resolveSwitchAccountHome: async (agent) =>
        agent === 'antigravity' ? antigravityHome : agent === 'codex' ? codexHome : claudeHome,
      ...hostDeps
    }
  })
  return rig
}

async function createIdleRig(overrides: Parameters<typeof createQueuedMessageTestRig>[0] = {}) {
  const current = await createRig(overrides)
  const first = await current.workingSend()
  await current.settleAccepted(first, 'first')
  return current
}

async function appendAssistantReply(
  current: QueuedMessageTestRig,
  text: string,
  turnId: string
): Promise<void> {
  current
    .providerEvents()
    .appendItem(
      { provider: 'claude', sessionId: THREAD, uuid: `${turnId}-reply` },
      { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] },
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  await current.host.flushStreamedEvents(SESSION)
}

async function listDividers(current: QueuedMessageTestRig) {
  const page = await current.host.history({ sessionId: SESSION, direction: 'tail' })
  if (!page.ok) {
    throw new Error('history refused')
  }
  return page.page.items.filter(
    (item) =>
      item.body.kind === 'status' &&
      item.body.presentation === AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION
  )
}

function dispatchedText(call: Parameters<QueuedMessageTestRig['dispatch']>): string {
  return call[0].body.blocks
    .filter((block): block is { type: 'text'; text: string } => block.type === 'text')
    .map((block) => block.text)
    .join('\n')
}

describe('staged target selection for non-composer wakes', () => {
  it('1. switches to staged antigravity on non-composer wake, clears staged target, writes one divider, and carries handoff', async () => {
    const current = await createRig()
    const first = await current.workingSend()
    await appendAssistantReply(current, 'Claude checked the bot item.', 'turn-1')
    await current.settleAccepted(first, 'first')
    const before = current.dispatch.mock.calls.length

    const staged = await stageTarget(current, AGY_PICK)
    expect(staged).toMatchObject({ ok: true, value: { stagedTargetSelection: AGY_PICK } })
    // Staging alone must not switch or write a divider.
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
    expect(await listDividers(current)).toHaveLength(0)

    const wake = await current.send('Quick reply from sidebar', undefined, { internal: true })
      .result
    expect(wake).toMatchObject({ ok: true, value: { submission: {} } })

    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
    expect(current.store.getRecord(SESSION)?.provider).toBe('antigravity')
    expect(current.store.getRecord(SESSION)?.stagedTargetSelection).toBeUndefined()
    const dividers = await listDividers(current)
    expect(dividers).toHaveLength(1)
    expect(dividers[0]!.body).toMatchObject({
      harnessSwitch: {
        fromAgent: 'claude',
        toAgent: 'antigravity',
        toModel: 'gemini-4-neon-medium'
      }
    })
    expect(dispatchedText(current.dispatch.mock.calls[before]!)).toContain(
      'Claude checked the bot item.'
    )
    expect(dispatchedText(current.dispatch.mock.calls[before]!)).toContain(
      'Quick reply from sidebar'
    )
    expect(current.dispatch.mock.calls[before]![0].executionOptions?.model).toBe(
      'gemini-4-neon-medium'
    )
  })

  // #80743: a reopened worker's brief waited for its own Dispatch to end before switching.
  it("runs another agent's message on the current agent while a Dispatch is open, then switches", async () => {
    let dispatchOpen = true
    const current = await createIdleRig({ hostDeps: { hasOpenDispatch: () => dispatchOpen } })
    const before = current.dispatch.mock.calls.length
    const fromAgent = {
      internal: true as const,
      from: { kind: 'agent' as const, senders: [], orchestration: null }
    }
    expect(await stageTarget(current, AGY_PICK)).toMatchObject({ ok: true })

    expect(await current.send('Task brief', undefined, fromAgent).result).toMatchObject({
      ok: true,
      value: { submission: {} }
    })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
    expect(dispatchedText(current.dispatch.mock.calls[before]!)).toContain('Task brief')
    expect(current.store.getRecord(SESSION)).toMatchObject({
      provider: 'claude',
      stagedTargetSelection: AGY_PICK
    })
    await current.settleAccepted(current.dispatch.mock.calls[before]![0].clientMessageId, 'brief')

    const explicit = { ...fromAgent, targetSelection: { agent: 'codex' as const } }
    expect(await current.send('On Codex', undefined, explicit).result).toMatchObject({
      ok: true,
      value: { queued: { state: 'waiting' } }
    })
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')

    dispatchOpen = false
    current.host.collaboratorsForTests().clientDelivery.publishGenerationEnded(SESSION)
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 2))
    expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
  })

  it("switches to the staged agent for another agent's message when no Dispatch is open", async () => {
    const current = await createIdleRig({ hostDeps: { hasOpenDispatch: () => false } })
    const before = current.dispatch.mock.calls.length
    expect(await stageTarget(current, AGY_PICK)).toMatchObject({ ok: true })
    const from = { kind: 'agent' as const, senders: [], orchestration: null }
    await current.send('Mail', undefined, { internal: true, from }).result
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
    expect(current.store.getRecord(SESSION)?.provider).toBe('antigravity')
    expect(current.store.getRecord(SESSION)?.stagedTargetSelection).toBeUndefined()
  })

  it('2. staging back to claude (null) before wake stays on claude with zero dividers', async () => {
    const current = await createIdleRig()
    const before = current.dispatch.mock.calls.length

    expect(await stageTarget(current, { agent: 'antigravity' })).toMatchObject({ ok: true })
    expect(await stageTarget(current, null)).toMatchObject({
      ok: true,
      value: { stagedTargetSelection: null }
    })
    expect(current.store.getRecord(SESSION)?.stagedTargetSelection).toBeUndefined()

    const wake = await current.send('Quick reply after cancel', undefined, { internal: true })
      .result
    expect(wake).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
    expect(await listDividers(current)).toHaveLength(0)
  })

  it('3. mid-turn staged switch lets claude finish, then switches to antigravity with divider for queued wake', async () => {
    const current = await createRig()
    const running = await current.workingSend()
    const before = current.dispatch.mock.calls.length

    expect(await stageTarget(current, AGY_PICK)).toMatchObject({ ok: true })
    // Claude is still running; wake must queue instead of steering into Claude.
    const wake = await current.send('Sidebar reply while busy', undefined, { internal: true })
      .result
    expect(wake).toMatchObject({ ok: true, value: { queued: { state: 'waiting' } } })
    expect(current.dispatch.mock.calls).toHaveLength(before)
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')

    await current.settleAccepted(running, 'running')
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
    expect(current.store.getRecord(SESSION)?.provider).toBe('antigravity')
    expect(current.store.getRecord(SESSION)?.stagedTargetSelection).toBeUndefined()
    expect(await listDividers(current)).toHaveLength(1)
    expect(current.dispatch.mock.calls[before]![0].executionOptions?.model).toBe(
      'gemini-4-neon-medium'
    )
  })

  it('4. unsigned-in staged agent fails wake with agentSwitchFailed, zero divider, stays on claude, and clears staged target', async () => {
    const current = await createRig({
      hostDeps: {
        resolveSwitchAccountHome: async (agent) => {
          if (agent === 'antigravity') {
            throw new Error('not signed in')
          }
          return claudeHome
        }
      }
    })
    const first = await current.workingSend()
    await current.settleAccepted(first, 'first')
    const before = current.dispatch.mock.calls.length

    expect(await stageTarget(current, { agent: 'antigravity' })).toMatchObject({ ok: true })
    const failedWake = await current.send('Wake on unsigned-in agent', undefined, {
      internal: true
    }).result
    expect(failedWake).toMatchObject({ ok: true, value: { submission: {} } })
    const failedId =
      failedWake.ok && 'submission' in failedWake.value ? failedWake.value.clientMessageId : ''

    await eventually(async () => {
      expect(current.store.getRecord(SESSION)?.stagedTargetSelection).toBeUndefined()
      const page = await current.host.history({ sessionId: SESSION, direction: 'tail' })
      expect(page.ok).toBe(true)
      const returned = page.ok
        ? page.page.queuedMessages?.find((m) => m.messageId === failedId)
        : undefined
      expect(returned).toMatchObject({ state: 'returned' })
    })
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
    expect(await listDividers(current)).toHaveLength(0)

    // Subsequent wake runs normally on Claude without loop-failing.
    const nextWake = await current.send('Follow-up wake on claude', undefined, { internal: true })
      .result
    expect(nextWake).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
  })

  it('5. provider-specific continuation retry does not inherit stagedTargetSelection', async () => {
    const current = await createIdleRig()
    const before = current.dispatch.mock.calls.length
    expect(await stageTarget(current, { agent: 'antigravity' })).toMatchObject({ ok: true })
    const fields = {
      body: hostTestMessage('Continue after usage limit'),
      usageLimitContinuation: {
        turnItemId: 'turn-1',
        resetsAt: 1_800_000_000_000,
        resetFromSwitch: true as const
      }
    }
    const cont = await current.host.send(QUEUED_RIG_CALLER, {
      envelope: {
        ...current.envelope(fields, 'agentSession.send', hostTestOperationId()),
        expectedRuntimeFence: current.store.getConversation(SESSION)!.currentFence
      },
      ...fields
    })
    expect(cont).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
    expect(current.store.getRecord(SESSION)?.stagedTargetSelection).toMatchObject({
      agent: 'antigravity'
    })
    expect(await listDividers(current)).toHaveLength(0)
  })

  it('6. stagedTargetSelection persists across restart, publishes on statusSummary, and is consumed by next wake', async () => {
    const current = await createIdleRig({ probeOwner: async () => ({ outcome: 'pid-absent' }) })
    expect(await stageTarget(current, AGY_PICK)).toMatchObject({ ok: true })

    await current.crashRestartHostFromDisk()
    expect(current.store.getRecord(SESSION)?.stagedTargetSelection).toMatchObject(AGY_PICK)
    await current.host.history({ sessionId: SESSION, direction: 'tail' })
    await eventually(() => expect(current.host.readStatusSummary(SESSION)).toBeDefined())
    expect(current.host.readStatusSummary(SESSION)?.stagedTargetSelection).toMatchObject(AGY_PICK)

    const before = current.dispatch.mock.calls.length
    const wake = await current.send('Wake after restart', undefined, {
      internal: true,
      fence: current.store.getConversation(SESSION)!.currentFence
    }).result
    expect(wake).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
    expect(current.store.getRecord(SESSION)?.provider).toBe('antigravity')
    expect(current.store.getRecord(SESSION)?.stagedTargetSelection).toBeUndefined()
    expect(await listDividers(current)).toHaveLength(1)
  })

  it('7. no-op clear/stage does 0 store writes, 0 status frames, and 0 operational bumps; real stage emits 1 status frame and 0 operational bumps', async () => {
    const current = await createIdleRig()
    await eventually(() => expect(current.host.readStatusSummary(SESSION)?.status).toBe('idle'))
    await current.host.drainStatusWrites()

    const statusFrames: unknown[] = []
    const operationalEvents: unknown[] = []
    const unsubStatus = current.host.subscribeStatus({
      id: 'staged-target-test',
      emit: (event) => {
        if (event.type === 'status' && event.session.sessionId === SESSION) {
          statusFrames.push(event.session)
        }
      }
    })
    const unsubPub = current.host.observeConversationPublications(SESSION, {
      next: (event) => {
        if (event.kind === 'operational') {
          operationalEvents.push(event)
        }
      },
      error: () => {}
    })
    const updateSpy = vi.spyOn(current.store, 'updateRecord')
    const stagedWrites = () =>
      updateSpy.mock.calls.filter(([, command]) => command.kind === 'staged-target-selection')
    try {
      expect(await stageTarget(current, null)).toMatchObject({
        ok: true,
        value: { stagedTargetSelection: null }
      })
      expect(stagedWrites()).toHaveLength(0)
      expect(statusFrames).toHaveLength(0)
      expect(operationalEvents).toHaveLength(0)

      expect(await stageTarget(current, AGY_PICK)).toMatchObject({
        ok: true,
        value: { stagedTargetSelection: AGY_PICK }
      })
      expect(stagedWrites()).toHaveLength(1)
      await eventually(() => expect(statusFrames).toHaveLength(1))
      expect(operationalEvents).toHaveLength(0)

      updateSpy.mockClear()
      statusFrames.length = 0
      expect(await stageTarget(current, AGY_PICK)).toMatchObject({
        ok: true,
        value: { stagedTargetSelection: AGY_PICK }
      })
      expect(stagedWrites()).toHaveLength(0)
      expect(statusFrames).toHaveLength(0)
      expect(operationalEvents).toHaveLength(0)
    } finally {
      unsubStatus()
      unsubPub()
    }
  })

  it('8. internal continuation: true sends do not inherit stagedTargetSelection and preserve it for the next real wake', async () => {
    const current = await createIdleRig()
    const before = current.dispatch.mock.calls.length
    expect(await stageTarget(current, { agent: 'antigravity' })).toMatchObject({ ok: true })
    const fields = { body: hostTestMessage('Write the answer now from what you already have.') }
    const cont = await current.host.send(QUEUED_RIG_CALLER, {
      envelope: {
        ...current.envelope(fields, 'agentSession.send', hostTestOperationId()),
        expectedRuntimeFence: current.store.getConversation(SESSION)!.currentFence
      },
      ...fields,
      continuation: true
    })
    expect(cont).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
    expect(current.store.getRecord(SESSION)?.stagedTargetSelection).toMatchObject({
      agent: 'antigravity'
    })
    expect(await listDividers(current)).toHaveLength(0)
  })

  it('refuses a send that would inherit an agent the caller cannot use, but replays one already accepted', async () => {
    const current = await createIdleRig()
    const limited = { ...QUEUED_RIG_CALLER, readsAgent: (agent: string) => agent !== 'antigravity' }
    const messageParams = (text: string) => {
      const fields = { body: hostTestMessage(text) }
      return {
        envelope: {
          ...current.envelope(fields, 'agentSession.send', hostTestOperationId()),
          expectedRuntimeFence: current.store.getConversation(SESSION)!.currentFence
        },
        ...fields,
        userSend: true as const
      }
    }
    const accepted = messageParams('Sent before the pick')
    expect(await current.host.send(limited, accepted)).toMatchObject({ ok: true, replayed: false })
    expect(await stageTarget(current, AGY_PICK)).toMatchObject({ ok: true })

    expect(await current.host.send(limited, accepted)).toMatchObject({ ok: true, replayed: true })

    const refused = messageParams('Sent after the pick')
    expect(await current.host.send(limited, refused)).toMatchObject({
      ok: false,
      refusal: { code: 'agent_session_operation_invalid' }
    })
    expect(await stageTarget(current, null)).toMatchObject({ ok: true })
    expect(await current.host.send(limited, refused)).toMatchObject({ ok: true, replayed: false })
  })

  it('9. savedStructuredAgentSessionStatus preserves stagedTargetSelection for cold-boot seeded status summaries', async () => {
    const current = await createRig()
    expect(await stageTarget(current, AGY_PICK)).toMatchObject({ ok: true })
    expect(
      savedStructuredAgentSessionStatus(current.store.getConversation(SESSION)!)
        .stagedTargetSelection
    ).toMatchObject(AGY_PICK)
  })
})
