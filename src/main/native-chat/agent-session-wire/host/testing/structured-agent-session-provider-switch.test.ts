import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION } from '../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import {
  canRestorePreviousProviderHandleChain,
  commitAgentSessionProviderSwitch
} from '../../../../runtime/agent-session/records/agent-session-record-provider-switch'
import { withStructuredChatStatus } from '../../../../runtime/session-lifecycle/projection/runtime-mobile-structured-tab-status'
import { SwitchProviderParams } from '../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

vi.mock(
  '../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release',
  () => ({ isAgentSessionProviderSwitchReleased: () => true })
)

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  await rig?.dispose()
  rig = undefined
})

const claudeHome = { variable: 'CLAUDE_CONFIG_DIR', path: '/private-fixture/claude' } as const
const codexHome = { variable: 'CODEX_HOME', path: '/private-fixture/codex' } as const

function currentFence(current: QueuedMessageTestRig): number {
  return current.store.getConversation(SESSION)!.currentFence
}

async function switchHarness(
  current: QueuedMessageTestRig,
  agent: 'claude' | 'codex',
  options?: Record<string, string>,
  clientOperationId = hostTestOperationId(),
  accountHomeOverride?: { variable: string; path: string }
) {
  const fence = currentFence(current)
  const fields = { agent, ...(options && Object.keys(options).length > 0 ? { options } : {}) }
  const env = {
    ...current.envelope(fields, 'agentSession.switchProvider', clientOperationId),
    expectedRuntimeFence: fence
  }
  expect(
    SwitchProviderParams.safeParse({ envelope: env, agent, ...(options ? { options } : {}) })
      .success
  ).toBe(true)
  return current.host.mutations.switchProvider(QUEUED_RIG_CALLER, {
    envelope: env,
    agent,
    accountHome: accountHomeOverride ?? (agent === 'claude' ? claudeHome : codexHome),
    ...(options ? { options } : {})
  })
}

async function appendAssistantReply(
  current: QueuedMessageTestRig,
  provider: 'claude',
  text: string,
  turnId: string
): Promise<void> {
  current
    .providerEvents()
    .appendItem(
      { provider, sessionId: THREAD, uuid: `${turnId}-reply` },
      { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] },
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  await current.host.flushStreamedEvents(SESSION)
}

async function waitForIdleLoop(current: QueuedMessageTestRig): Promise<void> {
  await eventually(() =>
    expect(current.host.collaboratorsForTests().conversationDelivery.loop.isRunning(SESSION)).toBe(
      false
    )
  )
}

async function listHarnessSwitchDividers(current: QueuedMessageTestRig) {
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
  const body = call[0].body
  return body.blocks
    .filter((block): block is { type: 'text'; text: string } => block.type === 'text')
    .map((block) => block.text)
    .join('\n')
}

describe('in-chat harness switching', () => {
  it('switches idle chat with prior history, writes one inline divider, hands off context once, and runs natively after', async () => {
    const current = await createQueuedMessageTestRig({ agent: 'claude', restartable: true })
    rig = current

    const firstId = await current.workingSend()
    await appendAssistantReply(current, 'claude', 'Claude analyzed auth.ts thoroughly.', 'turn-1')
    await current.settleAccepted(firstId, 'one')
    await waitForIdleLoop(current)

    const switched = await switchHarness(current, 'codex', {
      model: 'gpt-6.2-sol',
      effort: 'high'
    })
    expect(switched).toMatchObject({
      ok: true,
      value: {
        agent: 'codex',
        applied: 'immediate',
        options: { model: 'gpt-6.2-sol', effort: 'high' }
      }
    })

    // Old idle child was retired and persisted record moved cleanly to codex with handoff required.
    expect(current.host.collaboratorsForTests().sessions.get(SESSION)?.child).toBeNull()
    const recordAfterSwitch = current.store.getRecord(SESSION)!
    expect(recordAfterSwitch.provider).toBe('codex')
    expect(recordAfterSwitch.providerHandleChain).toEqual([])
    expect(recordAfterSwitch.providerHandoff).toMatchObject({
      fromProvider: 'claude',
      toProvider: 'codex',
      contextRequired: true
    })

    // One inline harness-switched status item was persisted to the journal.
    const dividers = await listHarnessSwitchDividers(current)
    expect(dividers).toHaveLength(1)
    expect(dividers[0]?.body).toMatchObject({
      kind: 'status',
      presentation: AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION,
      harnessSwitch: { fromAgent: 'claude', toAgent: 'codex', toModel: 'gpt-6.2-sol' }
    })

    // First turn on Codex receives budgeted conversation history including Claude's reply,
    // without mutating the stored user message bubble.
    const dispatchBefore = current.dispatch.mock.calls.length
    const second = current.send('Now write the unit tests for auth.ts', undefined, {
      fence: currentFence(current)
    })
    expect(await second.result).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls.length).toBe(dispatchBefore + 1))

    const handoffCall = current.dispatch.mock.calls[dispatchBefore]!
    const sentPrompt = dispatchedText(handoffCall)
    expect(sentPrompt).toContain('Claude analyzed auth.ts thoroughly.')
    expect(sentPrompt).toContain('Now write the unit tests for auth.ts')

    // Persisted journal user message contains only the user's own prompt text.
    const historyAfter = await current.host.history({ sessionId: SESSION, direction: 'tail' })
    expect(historyAfter.ok).toBe(true)
    if (historyAfter.ok) {
      const userMessages = historyAfter.page.items.filter(
        (item) => item.body.kind === 'message' && item.body.role === 'user'
      )
      const latestUser = userMessages.at(-1)
      expect(latestUser?.body.kind === 'message' ? latestUser.body.blocks : []).toEqual([
        { type: 'text', text: 'Now write the unit tests for auth.ts' }
      ])
    }

    // Handoff flag clears once accepted (not merely admitted) so subsequent Codex turns run natively.
    expect(current.store.getRecord(SESSION)?.providerHandoff?.contextRequired).toBe(true)
    await current.settleAccepted(second.id, 'two')
    expect(current.store.getRecord(SESSION)?.providerHandoff).toBeUndefined()
    await waitForIdleLoop(current)

    const third = current.send('One more assertion please', undefined, {
      fence: currentFence(current)
    })
    expect(await third.result).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls.length).toBe(dispatchBefore + 2))
    const nativeCall = current.dispatch.mock.calls[dispatchBefore + 1]!
    expect(dispatchedText(nativeCall)).toBe('One more assertion please')
  })

  it('switches an empty chat without emitting a divider or requiring handoff context', async () => {
    const current = await createQueuedMessageTestRig({ agent: 'claude', restartable: true })
    rig = current

    const switched = await switchHarness(current, 'codex')
    expect(switched).toMatchObject({
      ok: true,
      value: { agent: 'codex', applied: 'immediate' }
    })
    expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
    expect(current.store.getRecord(SESSION)?.providerHandoff).toBeUndefined()
    expect(await listHarnessSwitchDividers(current)).toEqual([])
  })

  it('commits a queued message target at dispatch and writes its divider before the message', async () => {
    const current = await createQueuedMessageTestRig({
      agent: 'claude',
      restartable: true,
      hostDeps: { resolveAgentAccountHome: async () => codexHome }
    })
    rig = current

    const queued = current.send('Run this on Codex', 'queue-if-active', {
      targetSelection: { agent: 'codex', options: { model: 'gpt-6.2-sol' } }
    })
    expect(await queued.result).toMatchObject({ ok: true })
    await eventually(() => expect(current.store.getRecord(SESSION)?.provider).toBe('codex'))
    expect(await listHarnessSwitchDividers(current)).toHaveLength(1)
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(1))
  })

  it('holds only a queued target whose account cannot resolve and leaves the current agent intact', async () => {
    const current = await createQueuedMessageTestRig({
      agent: 'claude',
      restartable: true,
      hostDeps: {
        resolveAgentAccountHome: async () => {
          throw new Error('not signed in')
        }
      }
    })
    rig = current

    const failed = current.send('Use unavailable Codex', 'queue-if-active', {
      targetSelection: { agent: 'codex' }
    })
    const next = current.send('Keep this queued', 'queue-if-active')
    expect(await failed.result).toMatchObject({ ok: true })
    expect(await next.result).toMatchObject({ ok: true })
    await eventually(async () => expect(await current.drafts()).toMatchObject([{ paused: true }]))
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
    expect(await current.drafts()).toHaveLength(2)
  })

  it('restores original native handle chain and tombstones divider when switching back before sending', async () => {
    const current = await createQueuedMessageTestRig({ agent: 'claude', restartable: true })
    rig = current

    const firstId = await current.workingSend()
    await appendAssistantReply(current, 'claude', 'Original Claude answer.', 'turn-1')
    await current.settleAccepted(firstId, 'one')
    await waitForIdleLoop(current)
    const originalChain = current.store.getRecord(SESSION)!.providerHandleChain

    expect(await switchHarness(current, 'codex')).toMatchObject({
      ok: true,
      value: { agent: 'codex', applied: 'immediate' }
    })
    expect(await listHarnessSwitchDividers(current)).toHaveLength(1)

    // Switching back to Claude before sending restores its original handle chain and drops the divider.
    expect(await switchHarness(current, 'claude')).toMatchObject({
      ok: true,
      value: { agent: 'claude', applied: 'immediate' }
    })
    expect(await listHarnessSwitchDividers(current)).toEqual([])
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
    expect(current.store.getRecord(SESSION)?.providerHandleChain).toEqual(originalChain)
    expect(current.store.getRecord(SESSION)?.providerHandoff).toBeUndefined()
  })

  it('mints a fresh providerContextBoundary on Claude -> Codex -> Claude after a Codex turn so launch never collides', async () => {
    const current = await createQueuedMessageTestRig({ agent: 'claude', restartable: true })
    rig = current

    const t1 = await current.workingSend()
    await appendAssistantReply(current, 'claude', 'Claude turn 1.', 't1')
    await current.settleAccepted(t1, 't1')
    await waitForIdleLoop(current)

    expect(await switchHarness(current, 'codex')).toMatchObject({ ok: true })
    const t2 = current.send('Codex turn 2', undefined, { fence: currentFence(current) })
    await t2.result
    await eventually(() => expect(current.dispatch.mock.calls.length).toBe(2))
    await current.settleAccepted(t2.id, 't2')
    await waitForIdleLoop(current)

    // Now switch back to Claude: a fresh boundary prevents deterministic sessionId collision.
    expect(await switchHarness(current, 'claude')).toMatchObject({ ok: true })
    const afterBack = current.store.getRecord(SESSION)!
    expect(afterBack.provider).toBe('claude')
    expect(afterBack.providerHandleChain).toEqual([])
    expect(afterBack.providerContextBoundary?.operationId).toContain('switch:')
    expect(afterBack.providerHandoff?.contextRequired).toBe(true)
  })

  it('stages a switch during a running turn, queues follow-ups instead of steering, and commits with full context after settlement', async () => {
    const current = await createQueuedMessageTestRig({ agent: 'claude', restartable: true })
    rig = current

    const runningId = await current.workingSend()
    const runningChild = current.host.collaboratorsForTests().sessions.get(SESSION)?.child
    expect(runningChild).not.toBeNull()

    // Request switch to Codex while Claude's turn is running.
    const staged = await switchHarness(current, 'codex', { model: 'gpt-6.2-sol', effort: 'med' })
    expect(staged).toMatchObject({
      ok: true,
      value: {
        agent: 'codex',
        applied: 'pending',
        options: { model: 'gpt-6.2-sol', effort: 'med' }
      }
    })
    // Running Claude child is untouched and record.provider remains 'claude'.
    expect(current.host.collaboratorsForTests().sessions.get(SESSION)?.child).toBe(runningChild)
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
    expect(current.store.getRecord(SESSION)?.pendingProviderSwitch?.provider).toBe('codex')

    // A follow-up message sent while a switch is pending MUST queue (not steer into Claude).
    const dispatchBeforeQueue = current.dispatch.mock.calls.length
    const queued = current.send('Follow up on Codex after Claude finishes', undefined, {
      fence: currentFence(current)
    })
    expect(await queued.result).toMatchObject({ ok: true })
    expect(current.dispatch.mock.calls.length).toBe(dispatchBeforeQueue)
    expect(await current.drafts()).toHaveLength(1)

    // Claude finishes its reply and settles.
    await appendAssistantReply(
      current,
      'claude',
      'Claude finished its running turn!',
      'turn-running'
    )
    await current.settleAccepted(runningId, 'running')

    // Pending switch commits automatically, writes the divider after Claude's reply, and holds
    // queued messages paused until the user explicitly sends them on the new provider.
    await eventually(async () => {
      expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
      expect(await current.drafts()).toMatchObject([{ state: 'waiting', paused: true }])
    })
    expect(current.store.getRecord(SESSION)?.pendingProviderSwitch).toBeUndefined()
    expect(await listHarnessSwitchDividers(current)).toHaveLength(1)
    expect(current.dispatch.mock.calls.length).toBe(dispatchBeforeQueue)
    const [heldDraft] = await current.drafts()

    expect(await current.sendNow(heldDraft!.messageId)).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls.length).toBe(dispatchBeforeQueue + 1))

    // Verify transcript order: Claude reply -> inline divider -> queued Codex prompt.
    const pageAfter = await current.host.history({ sessionId: SESSION, direction: 'tail' })
    expect(pageAfter.ok).toBe(true)
    if (pageAfter.ok) {
      const items = pageAfter.page.items
      const replyIdx = items.findIndex(
        (item) =>
          item.body.kind === 'message' &&
          item.body.role === 'assistant' &&
          item.body.blocks.some(
            (block) =>
              block.type === 'text' && block.text.includes('Claude finished its running turn!')
          )
      )
      const dividerIdx = items.findIndex(
        (item) =>
          item.body.kind === 'status' &&
          item.body.presentation === AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION
      )
      const queuedIdx = items.findIndex(
        (item) =>
          item.body.kind === 'message' &&
          item.body.role === 'user' &&
          item.body.blocks.some(
            (block) =>
              block.type === 'text' &&
              block.text.includes('Follow up on Codex after Claude finishes')
          )
      )
      expect(replyIdx).toBeGreaterThanOrEqual(0)
      expect(dividerIdx).toBeGreaterThan(replyIdx)
      expect(queuedIdx).toBeGreaterThan(dividerIdx)
    }

    const codexCall = current.dispatch.mock.calls[dispatchBeforeQueue]!
    const codexPrompt = dispatchedText(codexCall)
    expect(codexPrompt).toContain('Claude finished its running turn!')
    expect(codexPrompt).toContain('Follow up on Codex after Claude finishes')
  })

  it('commits a staged switch automatically when the running turn settles even with no queued message', async () => {
    const current = await createQueuedMessageTestRig({ agent: 'claude', restartable: true })
    rig = current

    const runningId = await current.workingSend()
    expect(await switchHarness(current, 'codex', { model: 'gpt-6.2-sol' })).toMatchObject({
      ok: true,
      value: { agent: 'codex', applied: 'pending' }
    })
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')

    await appendAssistantReply(current, 'claude', 'Claude finished cleanly.', 'turn-1')
    await current.settleAccepted(runningId, 'one')

    await eventually(() => expect(current.store.getRecord(SESSION)?.provider).toBe('codex'))
    expect(current.store.getRecord(SESSION)?.pendingProviderSwitch).toBeUndefined()
    expect(current.host.collaboratorsForTests().sessions.get(SESSION)?.child).toBeNull()
    expect(await listHarnessSwitchDividers(current)).toHaveLength(1)
  })

  it('cancels a pending switch if the user switches back to the active harness while a turn runs', async () => {
    const current = await createQueuedMessageTestRig({ agent: 'claude', restartable: true })
    rig = current

    await current.workingSend()
    expect(await switchHarness(current, 'codex')).toMatchObject({
      ok: true,
      value: { agent: 'codex', applied: 'pending' }
    })
    expect(current.store.getRecord(SESSION)?.pendingProviderSwitch?.provider).toBe('codex')

    const cancelled = await switchHarness(current, 'claude')
    expect(cancelled).toMatchObject({
      ok: true,
      value: { agent: 'claude', applied: 'immediate' }
    })
    expect(current.store.getRecord(SESSION)?.pendingProviderSwitch).toBeUndefined()
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
  })

  it('preserves switched provider, inline divider, and pending handoff context across host restart from disk', async () => {
    const current = await createQueuedMessageTestRig({ agent: 'claude', restartable: true })
    rig = current

    const firstId = await current.workingSend()
    await appendAssistantReply(
      current,
      'claude',
      'Persisted Claude context before reload.',
      'turn-1'
    )
    await current.settleAccepted(firstId, 'one')
    await waitForIdleLoop(current)

    expect(await switchHarness(current, 'codex', { model: 'gpt-6.2-sol' })).toMatchObject({
      ok: true,
      value: { agent: 'codex', applied: 'immediate' }
    })

    // Simulate full app reload / host restart from disk.
    await current.crashRestartHostFromDisk()

    expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
    expect(current.store.getRecord(SESSION)?.providerHandoff?.contextRequired).toBe(true)
    const dividersAfterReload = await listHarnessSwitchDividers(current)
    expect(dividersAfterReload).toHaveLength(1)
    expect(dividersAfterReload[0]?.body).toMatchObject({
      kind: 'status',
      presentation: AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION,
      harnessSwitch: { fromAgent: 'claude', toAgent: 'codex', toModel: 'gpt-6.2-sol' }
    })

    // Next turn after reload still hands off prior conversation context into Codex.
    const dispatchBefore = current.dispatch.mock.calls.length
    const afterReload = current.send('Continue after app reload', undefined, {
      fence: currentFence(current)
    })
    expect(await afterReload.result).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls.length).toBe(dispatchBefore + 1))

    const promptAfterReload = dispatchedText(current.dispatch.mock.calls[dispatchBefore]!)
    expect(promptAfterReload).toContain('Persisted Claude context before reload.')
    expect(promptAfterReload).toContain('Continue after app reload')
  })

  it('recovers and commits a staged switch after a crash during a running turn', async () => {
    const current = await createQueuedMessageTestRig({
      agent: 'claude',
      restartable: true,
      probeOwner: async () => ({ outcome: 'pid-absent' })
    })
    rig = current

    await current.workingSend()
    await appendAssistantReply(current, 'claude', 'Partial output before crash.', 'turn-crash')
    expect(await switchHarness(current, 'codex', { model: 'gpt-6.2-sol' })).toMatchObject({
      ok: true,
      value: { agent: 'codex', applied: 'pending' }
    })

    await current.crashRestartHostFromDisk()
    const dispatchBefore = current.dispatch.mock.calls.length
    const sent = current.send('Resume on Codex after crash', undefined, {
      fence: currentFence(current)
    })
    expect(await sent.result).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls.length).toBe(dispatchBefore + 1))

    expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
    expect(current.store.getRecord(SESSION)?.pendingProviderSwitch).toBeUndefined()
    expect(dispatchedText(current.dispatch.mock.calls[dispatchBefore]!)).toContain(
      'Resume on Codex after crash'
    )
  })

  it('does not leak outgoing harness options onto queued messages during a staged switch', async () => {
    const current = await createQueuedMessageTestRig({ agent: 'claude', restartable: true })
    rig = current

    const runningId = await current.workingSend()
    expect(
      await switchHarness(current, 'codex', { model: 'gpt-6.2-sol', effort: 'high' })
    ).toMatchObject({
      ok: true,
      value: { agent: 'codex', applied: 'pending' }
    })

    // Outgoing composer carries Claude options; host must drop them rather than sending them to Codex.
    const dispatchBefore = current.dispatch.mock.calls.length
    const queued = current.send('Run on Codex', undefined, {
      fence: currentFence(current),
      carried: { model: 'claude-opus-4-8', effort: 'max' }
    })
    expect(await queued.result).toMatchObject({ ok: true })

    await current.settleAccepted(runningId, 'running')
    await eventually(async () => {
      expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
      expect(await current.drafts()).toMatchObject([{ state: 'waiting', paused: true }])
    })
    expect(current.dispatch.mock.calls.length).toBe(dispatchBefore)
    const [heldDraft] = await current.drafts()
    expect(await current.sendNow(heldDraft!.messageId)).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls.length).toBe(dispatchBefore + 1))
    expect(current.dispatch.mock.calls[dispatchBefore]![0].executionOptions?.model).not.toBe(
      'claude-opus-4-8'
    )
  })

  it('keeps providerHandoff intact if the first switched turn is rejected after admission', async () => {
    const current = await createQueuedMessageTestRig({ agent: 'claude', restartable: true })
    rig = current

    const firstId = await current.workingSend()
    await appendAssistantReply(current, 'claude', 'Important context to preserve.', 'turn-1')
    await current.settleAccepted(firstId, 'one')
    await waitForIdleLoop(current)

    expect(await switchHarness(current, 'codex')).toMatchObject({ ok: true })
    const dispatchBefore = current.dispatch.mock.calls.length
    const failed = current.send('First Codex attempt', undefined, { fence: currentFence(current) })
    await failed.result
    await eventually(() => expect(current.dispatch.mock.calls.length).toBe(dispatchBefore + 1))

    // Late rejection must NOT lose providerHandoff.
    await current.settleRejected(failed.id, 'Authentication required')
    expect(current.store.getRecord(SESSION)?.providerHandoff?.contextRequired).toBe(true)
    await waitForIdleLoop(current)

    const retry = current.send('Retry Codex after sign-in', undefined, {
      fence: currentFence(current)
    })
    await retry.result
    await eventually(() => expect(current.dispatch.mock.calls.length).toBe(dispatchBefore + 2))
    expect(dispatchedText(current.dispatch.mock.calls[dispatchBefore + 1]!)).toContain(
      'Important context to preserve.'
    )
  })

  it('replays a retried switchProvider operation without cancelling a newer pending switch', async () => {
    const current = await createQueuedMessageTestRig({ agent: 'claude', restartable: true })
    rig = current

    await current.workingSend()
    const opA = hostTestOperationId()
    expect(await switchHarness(current, 'claude', undefined, opA)).toMatchObject({
      ok: true,
      replayed: false,
      value: { agent: 'claude', applied: 'unchanged' }
    })
    expect(await switchHarness(current, 'codex')).toMatchObject({
      ok: true,
      replayed: false,
      value: { agent: 'codex', applied: 'pending' }
    })
    // Replaying opA must NOT clear the newer pending Codex switch.
    expect(await switchHarness(current, 'claude', undefined, opA)).toMatchObject({
      ok: true,
      replayed: true
    })
    expect(current.store.getRecord(SESSION)?.pendingProviderSwitch?.provider).toBe('codex')
  })

  it('drops outgoing-provider options from messages queued BEFORE staging a switch', async () => {
    const current = await createQueuedMessageTestRig({ agent: 'claude', restartable: true })
    rig = current

    const runningId = await current.workingSend()
    // Queue a follow-up with Claude options BEFORE staging the switch to Codex.
    const dispatchBefore = current.dispatch.mock.calls.length
    const queuedBeforeSwitch = current.send('Queued before switching', 'queue-if-active', {
      fence: currentFence(current),
      carried: { model: 'claude-opus-4-8', effort: 'max' }
    })
    expect(await queuedBeforeSwitch.result).toMatchObject({ ok: true })
    expect(
      await switchHarness(current, 'codex', { model: 'gpt-6.2-sol', effort: 'high' })
    ).toMatchObject({ ok: true, value: { agent: 'codex', applied: 'pending' } })

    await current.settleAccepted(runningId, 'turn-pre-queue')
    await eventually(async () => {
      expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
      expect(await current.drafts()).toMatchObject([{ state: 'waiting', paused: true }])
    })
    expect(current.dispatch.mock.calls.length).toBe(dispatchBefore)
    const [heldDraft] = await current.drafts()
    expect(await current.sendNow(heldDraft!.messageId)).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls.length).toBe(dispatchBefore + 1))

    expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
    expect(current.dispatch.mock.calls[dispatchBefore]![0].executionOptions?.model).not.toBe(
      'claude-opus-4-8'
    )
    expect(current.dispatch.mock.calls[dispatchBefore]![0].executionOptions?.effort).not.toBe('max')
  })

  it('detects conversation history and hands it off even when large status rows fill the journal tail', async () => {
    const current = await createQueuedMessageTestRig({ agent: 'claude', restartable: true })
    rig = current

    const firstId = await current.workingSend()
    await appendAssistantReply(current, 'claude', 'Critical context before status storm.', 'turn-1')
    await current.settleAccepted(firstId, 'one')
    // Append >20 KiB of status rows after the conversation turn.
    for (let i = 0; i < 24; i++) {
      current
        .providerEvents()
        .appendItem(
          { provider: 'claude', sessionId: THREAD, uuid: `status-noise-${i}` },
          { kind: 'status', text: `status detail ${i}: ${'x'.repeat(1_200)}` },
          { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
        )
    }
    await current.host.flushStreamedEvents(SESSION)
    await waitForIdleLoop(current)

    expect(await switchHarness(current, 'codex')).toMatchObject({
      ok: true,
      value: { agent: 'codex', applied: 'immediate' }
    })
    expect(current.store.getRecord(SESSION)?.providerHandoff?.contextRequired).toBe(true)

    const dispatchBefore = current.dispatch.mock.calls.length
    const next = current.send('Continue after status storm', undefined, {
      fence: currentFence(current)
    })
    expect(await next.result).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls.length).toBe(dispatchBefore + 1))
    expect(dispatchedText(current.dispatch.mock.calls[dispatchBefore]!)).toContain(
      'Critical context before status storm.'
    )
  })

  it('keeps providerHandoff intact when a slash command is accepted before the first ordinary turn', async () => {
    const current = await createQueuedMessageTestRig({ agent: 'claude', restartable: true })
    rig = current

    const firstId = await current.workingSend()
    await appendAssistantReply(current, 'claude', 'Context that must survive /review.', 'turn-1')
    await current.settleAccepted(firstId, 'one')
    await waitForIdleLoop(current)

    expect(await switchHarness(current, 'codex')).toMatchObject({ ok: true })
    const dispatchBefore = current.dispatch.mock.calls.length
    const slash = current.send('/review', undefined, { fence: currentFence(current) })
    expect(await slash.result).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls.length).toBe(dispatchBefore + 1))
    expect(dispatchedText(current.dispatch.mock.calls[dispatchBefore]!)).toBe('/review')

    await current.settleAccepted(slash.id, 'slash-review')
    expect(current.store.getRecord(SESSION)?.providerHandoff?.contextRequired).toBe(true)
    await waitForIdleLoop(current)

    const followUp = current.send('Now summarize our earlier plan', undefined, {
      fence: currentFence(current)
    })
    expect(await followUp.result).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls.length).toBe(dispatchBefore + 2))
    expect(dispatchedText(current.dispatch.mock.calls[dispatchBefore + 1]!)).toContain(
      'Context that must survive /review.'
    )
  })

  it('does not resurrect pre-clear native handles after a simulated downgrade /clear and switch back', async () => {
    const current = await createQueuedMessageTestRig({ agent: 'claude', restartable: true })
    rig = current

    const firstId = await current.workingSend()
    await appendAssistantReply(current, 'claude', 'Before downgrade clear.', 'turn-1')
    await current.settleAccepted(firstId, 'one')
    await waitForIdleLoop(current)

    expect(await switchHarness(current, 'codex')).toMatchObject({ ok: true })
    const afterSwitch = current.store.getRecord(SESSION)!
    expect(afterSwitch.providerHandoff?.previousHandleChain?.length).toBeGreaterThan(0)

    // Simulate an older build executing /clear: replaces providerContextBoundary while leaving unknown providerHandoff.
    const downgradedAfterClear = {
      ...afterSwitch,
      providerContextBoundary: {
        operationId: 'clear-from-older-build',
        afterFence: afterSwitch.lease.runtimeFence,
        clearedAt: afterSwitch.updatedAt + 100
      }
    }

    // Switching back to Claude must NOT restore the pre-clear handle chain or erase the clear boundary.
    expect(canRestorePreviousProviderHandleChain(downgradedAfterClear, 'claude', claudeHome)).toBe(
      false
    )
    const afterReturn = commitAgentSessionProviderSwitch(downgradedAfterClear, {
      provider: 'claude',
      accountHome: claudeHome,
      restorePrevious: true,
      now: afterSwitch.updatedAt + 200
    })
    expect(afterReturn.provider).toBe('claude')
    expect(afterReturn.providerHandleChain).toEqual([])
    expect(afterReturn.providerContextBoundary?.operationId).toMatch(/^switch:/)
  })

  it('does not restore an earlier account handle chain when switching back under a different account home', async () => {
    const current = await createQueuedMessageTestRig({ agent: 'claude', restartable: true })
    rig = current

    const firstId = await current.workingSend()
    await appendAssistantReply(current, 'claude', 'Account A conversation.', 'turn-1')
    await current.settleAccepted(firstId, 'one')
    await waitForIdleLoop(current)

    expect(await switchHarness(current, 'codex')).toMatchObject({ ok: true })
    expect(current.store.getRecord(SESSION)?.providerHandoff?.previousAccountHome).toEqual(
      claudeHome
    )

    // Switching back to Claude under a DIFFERENT account home must start fresh instead of binding Account A's handle.
    const claudeAccountB = { variable: 'CLAUDE_CONFIG_DIR', path: '/private-fixture/claude-b' }
    expect(
      await switchHarness(current, 'claude', undefined, hostTestOperationId(), claudeAccountB)
    ).toMatchObject({ ok: true })
    const afterReturn = current.store.getRecord(SESSION)!
    expect(afterReturn.provider).toBe('claude')
    expect(afterReturn.accountHome).toEqual(claudeAccountB)
    expect(afterReturn.providerHandleChain).toEqual([])
    expect(afterReturn.providerHandoff?.contextRequired).toBe(true)
  })

  it('does not restore the original handle when switching back after an accepted slash command on the target harness', async () => {
    const current = await createQueuedMessageTestRig({ agent: 'claude', restartable: true })
    rig = current

    const firstId = await current.workingSend()
    await appendAssistantReply(current, 'claude', 'Original Claude context.', 'turn-1')
    await current.settleAccepted(firstId, 'one')
    await waitForIdleLoop(current)

    expect(await switchHarness(current, 'codex')).toMatchObject({ ok: true })
    const dispatchBefore = current.dispatch.mock.calls.length
    const slash = current.send('/review', undefined, { fence: currentFence(current) })
    expect(await slash.result).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls.length).toBe(dispatchBefore + 1))
    await current.settleAccepted(slash.id, 'codex-review')
    await waitForIdleLoop(current)

    // Codex ran and minted a handle chain; switching back to Claude must NOT restore the pre-Codex handle.
    expect(await switchHarness(current, 'claude')).toMatchObject({ ok: true })
    const afterReturn = current.store.getRecord(SESSION)!
    expect(afterReturn.provider).toBe('claude')
    expect(afterReturn.providerHandleChain).toEqual([])
    expect(afterReturn.providerHandoff?.contextRequired).toBe(true)
  })

  it('detects prior history even when a 20 KiB rejected user message sits at the journal tail', async () => {
    const current = await createQueuedMessageTestRig({ agent: 'claude', restartable: true })
    rig = current

    const firstId = await current.workingSend()
    await appendAssistantReply(current, 'claude', 'Delivered earlier reply.', 'turn-1')
    await current.settleAccepted(firstId, 'one')
    await waitForIdleLoop(current)

    const dispatchBefore = current.dispatch.mock.calls.length
    const hugeRejected = current.send(`rejected payload ${'z'.repeat(20_000)}`, undefined, {
      fence: currentFence(current)
    })
    expect(await hugeRejected.result).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls.length).toBe(dispatchBefore + 1))
    await current.settleRejected(hugeRejected.id, 'Rate limited')
    await waitForIdleLoop(current)

    expect(await switchHarness(current, 'codex')).toMatchObject({ ok: true })
    expect(current.store.getRecord(SESSION)?.providerHandoff?.contextRequired).toBe(true)
    expect(await listHarnessSwitchDividers(current)).toHaveLength(1)
  })

  it('drops stale outgoing-harness options on a delayed direct send carrying the previous optionsAgent', async () => {
    const current = await createQueuedMessageTestRig({ agent: 'claude', restartable: true })
    rig = current

    expect(
      await switchHarness(current, 'codex', { model: 'gpt-6.2-sol', effort: 'high' })
    ).toMatchObject({
      ok: true
    })
    const dispatchBefore = current.dispatch.mock.calls.length
    const staleSend = current.send('Delayed send from Claude UI', undefined, {
      fence: currentFence(current),
      carried: { model: 'claude-opus-4-8', effort: 'max' },
      optionsAgent: 'claude'
    })
    expect(await staleSend.result).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls.length).toBe(dispatchBefore + 1))
    expect(current.dispatch.mock.calls[dispatchBefore]![0].executionOptions?.model).not.toBe(
      'claude-opus-4-8'
    )
  })

  it('preserves post-switch queued options on an imported transcript whose public epoch differs from its physical epoch', async () => {
    const current = await createQueuedMessageTestRig({ agent: 'claude', restartable: true })
    rig = current

    const journal = current.host.collaboratorsForTests().sessions.get(SESSION)!.journal
    const physicalEpoch = journal.physicalCursor().epoch
    expect(await switchHarness(current, 'codex')).toMatchObject({ ok: true })
    expect(current.store.getRecord(SESSION)?.providerSwitchedAt?.epoch).toBe(physicalEpoch)

    // Queue a Codex follow-up during a running Codex turn and verify its Codex options are preserved.
    const runningCodex = await current.workingSend()
    const dispatchBefore = current.dispatch.mock.calls.length
    const queuedCodex = current.send('Follow-up on Codex', 'queue-if-active', {
      fence: currentFence(current),
      carried: { model: 'gpt-6.1-sol', effort: 'low' },
      optionsAgent: 'codex'
    })
    expect(await queuedCodex.result).toMatchObject({ ok: true })
    await current.settleAccepted(runningCodex, 'codex-1')
    await eventually(() => expect(current.dispatch.mock.calls.length).toBe(dispatchBefore + 1))
    expect(current.dispatch.mock.calls[dispatchBefore]![0].executionOptions?.model).toBe(
      'gpt-6.1-sol'
    )
  })

  it('refuses switching while a rewind is unresolved', async () => {
    const current = await createQueuedMessageTestRig({ agent: 'claude', restartable: true })
    rig = current

    await current.store.updateRecord(SESSION, {
      kind: 'rewind',
      fence: currentFence(current),
      rewind: {
        operationId: 'rewind-1',
        callerKey: QUEUED_RIG_CALLER.callerKey,
        itemId: 'item-1',
        expectedEpoch: 'epoch-1',
        phase: 'prepared'
      },
      now: 1_700_000_000_000
    })

    expect(await switchHarness(current, 'codex')).toMatchObject({
      ok: false,
      refusal: { code: 'agent_session_operation_invalid', details: { reason: 'rewindUnconfirmed' } }
    })
  })

  it('projects the switched live agent onto mobile structured tab summaries', () => {
    const projected = withStructuredChatStatus(
      {
        type: 'agent-session',
        id: 'tab-1',
        title: 'Claude',
        sessionId: SESSION,
        agent: 'claude',
        isActive: true
      },
      'wt-1',
      () => [
        {
          paneKey: `chat:${SESSION}`,
          connectionId: null,
          worktreeId: 'wt-1',
          state: 'done',
          agentType: 'codex',
          prompt: '',
          stateStartedAt: 2_000,
          receivedAt: 2_000
        }
      ]
    )
    expect(projected.agent).toBe('codex')
  })

  it('recovers earlier user prompt and assistant prose on first harness switch behind a 300-tool-call tail', async () => {
    const current = await createQueuedMessageTestRig({ agent: 'claude', restartable: true })
    rig = current

    const firstId = await current.workingSend()
    await appendAssistantReply(
      current,
      'claude',
      'Billing retry uses exponential backoff.',
      'turn-1'
    )
    for (let i = 0; i < 300; i++) {
      current.providerEvents().appendItem(
        { provider: 'claude', sessionId: THREAD, uuid: `tool-tail-${i}` },
        {
          kind: 'tool-call',
          name: 'shell',
          callId: `call-${i}`,
          input: { command: `check-${i}` },
          state: 'completed',
          output: { head: 'ok', byteLength: 2, digest: `d-${i}`, truncated: false }
        },
        { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
    }
    await current.host.flushStreamedEvents(SESSION)
    await current.settleAccepted(firstId, 'one')
    await waitForIdleLoop(current)

    expect(await switchHarness(current, 'codex')).toMatchObject({ ok: true })
    const dispatchBefore = current.dispatch.mock.calls.length
    const followUp = current.send('Summarize the retry limits', undefined, {
      fence: currentFence(current)
    })
    expect(await followUp.result).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls.length).toBe(dispatchBefore + 1))

    const sentPrompt = dispatchedText(current.dispatch.mock.calls[dispatchBefore]!)
    expect(sentPrompt).toContain('[user] work on this')
    expect(sentPrompt).toContain('Billing retry uses exponential backoff.')
    expect(sentPrompt).toContain('Summarize the retry limits')
  })
})
