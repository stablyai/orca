import { afterEach, describe, expect, it } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION } from '../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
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
  options?: Record<string, string>
) {
  const clientOperationId = hostTestOperationId()
  const fence = currentFence(current)
  return current.host.mutations.switchProvider(QUEUED_RIG_CALLER, {
    envelope: {
      ...current.envelope(
        { agent, ...(options ? { options } : {}) },
        'agentSession.switchProvider',
        clientOperationId
      ),
      expectedRuntimeFence: fence
    },
    agent,
    accountHome: agent === 'claude' ? claudeHome : codexHome,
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

    // Handoff flag clears once accepted so subsequent Codex turns do not re-send handoff preamble.
    expect(current.store.getRecord(SESSION)?.providerHandoff).toBeUndefined()
    await current.settleAccepted(second.id, 'two')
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

  it('tombstones an unsent divider when switching back to the original harness before sending', async () => {
    const current = await createQueuedMessageTestRig({ agent: 'claude', restartable: true })
    rig = current

    const firstId = await current.workingSend()
    await appendAssistantReply(current, 'claude', 'Original Claude answer.', 'turn-1')
    await current.settleAccepted(firstId, 'one')
    await waitForIdleLoop(current)

    expect(await switchHarness(current, 'codex')).toMatchObject({
      ok: true,
      value: { agent: 'codex', applied: 'immediate' }
    })
    expect(await listHarnessSwitchDividers(current)).toHaveLength(1)

    // Switching back to Claude before sending tombstones the stale divider while keeping handoff context.
    expect(await switchHarness(current, 'claude')).toMatchObject({
      ok: true,
      value: { agent: 'claude', applied: 'immediate' }
    })
    expect(await listHarnessSwitchDividers(current)).toEqual([])
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
    expect(current.store.getRecord(SESSION)?.providerHandoff?.contextRequired).toBe(true)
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

    // Pending switch commits automatically, writes the divider after Claude's reply, starts Codex,
    // and dispatches the queued message with handoff context containing Claude's just-finished reply.
    await eventually(() => expect(current.dispatch.mock.calls.length).toBe(dispatchBeforeQueue + 1))

    expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
    expect(current.store.getRecord(SESSION)?.pendingProviderSwitch).toBeUndefined()
    expect(await listHarnessSwitchDividers(current)).toHaveLength(1)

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
})
