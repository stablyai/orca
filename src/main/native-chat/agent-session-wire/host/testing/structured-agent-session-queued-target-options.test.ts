import { afterEach, expect, it, vi } from 'vitest'
import { CLAUDE_STRUCTURED_AGENT } from '../../../../claude/structured/claude-structured-agent-definition'
import { MISTRAL_VIBE_LAUNCH_SPEC } from '../../../../mistral-vibe/mistral-vibe-acp-launch-spec'
import { acpStructuredAgentDefinition } from '../../../../acp/session/acp-structured-agent-definitions'
import { createConfiguredPermissionMode } from '../../../../bots/bot-provider-switch-sync'
import { agentSessionRefusalNotice } from '../../../../../shared/agent-session/failures/agent-session-refusal-notice'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { HOST_TEST_SESSION as SESSION } from './structured-agent-session-host-test-data.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  claudeAndCodexDeclared,
  structuredAgentsDeclaringNothing
} from '../../providers/testing/structured-agent-session-adapter-router.test-fixture'

const gate = vi.hoisted(() => ({ released: true }))
vi.mock(
  '../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release',
  () => ({ isAgentSessionProviderSwitchReleased: () => gate.released })
)

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  gate.released = true
  await rig?.dispose()
  rig = undefined
})

const codexHome = { variable: 'CODEX_HOME', path: '/private-fixture/codex' } as const

it.each([undefined, 'full-access'])(
  'persists the target override when the client carries %s',
  async (permissionMode) => {
    rig = await createQueuedMessageTestRig({
      agent: 'claude',
      restartable: true,
      hostDeps: {
        isProviderSwitchReleased: () => true,
        resolveSwitchAccountHome: async () => codexHome,
        configuredPermissionMode: createConfiguredPermissionMode({
          botOfRecord: () => null,
          getSettings: () => ({
            agentPermissionDefault: 'full-access',
            agentPermissionOverrides: { codex: 'own' }
          })
        })
      }
    })
    await rig.store.replaceSessionOptions({
      sessionId: SESSION,
      fence: rig.store.getConversation(SESSION)!.currentFence,
      permissionMode: 'full-access',
      now: 1_700_000_000_000
    })
    expect(
      await rig.send('Continue on Codex', undefined, {
        targetSelection: { agent: 'codex', ...(permissionMode ? { permissionMode } : {}) }
      }).result
    ).toMatchObject({ ok: true })
    await eventually(() => expect(rig!.store.getRecord(SESSION)?.provider).toBe('codex'))
    expect(rig.store.getRecord(SESSION)?.permissionMode).toBe('own')
  }
)

async function switchingRig(
  resolveSwitchAccountHome: (...args: unknown[]) => Promise<typeof codexHome> = async () =>
    codexHome
): Promise<QueuedMessageTestRig> {
  rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    hostDeps: { isProviderSwitchReleased: () => gate.released, resolveSwitchAccountHome }
  })
  return rig
}

async function rigOn(permissionMode: string): Promise<QueuedMessageTestRig> {
  const current = await switchingRig()
  await current.store.replaceSessionOptions({
    sessionId: SESSION,
    fence: current.store.getConversation(SESSION)!.currentFence,
    permissionMode,
    now: 1_700_000_000_000
  })
  return current
}

it.each(['full-access', 'own'])(
  'never lets a queued pick for %s widen what the chat may do',
  async (picked) => {
    const current = await rigOn('ask')
    const running = await current.workingSend()
    const sent = current.send('Codex, wider', 'queue-if-active', {
      targetSelection: { agent: 'codex', permissionMode: picked }
    })
    expect(await sent.result).toMatchObject({ ok: true })
    await current.settleAccepted(running, 'running')
    await eventually(() => expect(current.store.getRecord(SESSION)?.provider).toBe('codex'))
    expect(current.store.getRecord(SESSION)?.permissionMode).toBe('ask')
  }
)

it('keeps the queued Vibe switch on Ask if the outgoing chat widens before dispatch', async () => {
  rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    hostDeps: {
      agents: structuredAgentsDeclaringNothing([
        CLAUDE_STRUCTURED_AGENT,
        acpStructuredAgentDefinition(MISTRAL_VIBE_LAUNCH_SPEC)
      ]),
      isProviderSwitchReleased: () => true,
      resolveSwitchAccountHome: () =>
        Promise.resolve({ variable: 'VIBE_HOME', path: '/private-fixture/vibe' })
    }
  })
  const current = rig
  const setPermission = (permissionMode: string) =>
    current.store.replaceSessionOptions({
      sessionId: SESSION,
      fence: current.store.getConversation(SESSION)!.currentFence,
      permissionMode,
      now: 1_700_000_000_000
    })
  await setPermission('auto')
  const working = await current.workingSend()
  const queued = current.send('Continue on Vibe', 'queue-if-active', {
    targetSelection: { agent: 'mistral-vibe' }
  })
  expect(await queued.result).toMatchObject({ ok: true })
  await setPermission('full-access')
  await current.settleAccepted(working, 'running')
  await eventually(() =>
    expect(current.store.getRecord(SESSION)).toMatchObject({
      provider: 'mistral-vibe',
      permissionMode: 'ask'
    })
  )
})

it("runs each picked card with its own pick's model, never the outgoing agent's", async () => {
  const current = await switchingRig()
  const running = await current.workingSend()
  const outgoing = { model: 'claude-opus-4-8', effort: 'max' }
  for (const [text, model] of [
    ['First on Codex', 'gpt-6.2-sol'],
    ['Second on Codex', 'gpt-6.1-sol']
  ] as const) {
    // An over-long effort drops only itself, never the valid model beside it.
    const queued = current.send(text, 'queue-if-active', {
      carried: outgoing,
      targetSelection: { agent: 'codex', options: { model, effort: 'x'.repeat(65) } }
    })
    expect(await queued.result).toMatchObject({ ok: true })
  }
  await current.settleAccepted(running, 'running')
  await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(2))
  expect(current.dispatch.mock.calls[1]![0].executionOptions?.model).toBe('gpt-6.2-sol')

  await current.settleAccepted(current.dispatch.mock.calls[1]![0].clientMessageId, 'first-codex')
  await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(3))
  expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
  expect(current.dispatch.mock.calls[2]![0].executionOptions?.model).toBe('gpt-6.1-sol')
  expect(current.dispatch.mock.calls[2]![0].executionOptions?.effort).not.toBe('max')
})

it('resolves the target account under the permission mode the switch commits', async () => {
  const resolve = vi.fn(async () => codexHome)
  const current = await switchingRig(resolve)
  const first = await current.workingSend()
  await current.settleAccepted(first, 'first')

  const sent = current.send('Ask first on Codex', undefined, {
    targetSelection: { agent: 'codex', permissionMode: 'ask' }
  })
  expect(await sent.result).toMatchObject({ ok: true })
  await eventually(() => expect(current.store.getRecord(SESSION)?.provider).toBe('codex'))
  expect(resolve).toHaveBeenCalledWith(
    'codex',
    expect.anything(),
    current.store.getRecord(SESSION)?.permissionMode
  )
})

// Composed on Opus, then picked Sonnet for the same agent while switching was on.
async function queueSonnetPick(): Promise<{
  current: QueuedMessageTestRig
  running: string
  messageId: string
}> {
  const current = await switchingRig()
  const running = await current.workingSend()
  const queued = await current.send('Picked Sonnet', 'queue-if-active', {
    carried: { model: 'claude-opus-4-8' },
    targetSelection: { agent: 'claude', options: { model: 'claude-sonnet-5-5' } }
  }).result
  if (!queued.ok || !('queued' in queued.value)) {
    throw new Error('expected the pick to queue')
  }
  return { current, running, messageId: queued.value.queued.messageId }
}

it.each([
  [true, 'claude-sonnet-5-5'],
  [false, 'claude-opus-4-8']
])('runs a queued pick with switching on=%s on %s', async (released, model) => {
  const { current, running } = await queueSonnetPick()
  gate.released = released
  await current.settleAccepted(running, 'running')
  await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(2))
  expect(current.dispatch.mock.calls[1]![0].executionOptions?.model).toBe(model)
})

it.each([
  [true, 'claude-sonnet-5-5'],
  [false, 'claude-opus-4-8']
])('sends a queued pick now with switching on=%s on %s', async (released, model) => {
  const { current, messageId } = await queueSonnetPick()
  expect(await current.stop()).toMatchObject({ ok: true })
  gate.released = released
  const before = current.dispatch.mock.calls.length
  expect(await current.sendNow(messageId)).toMatchObject({ ok: true })
  await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
  expect(current.dispatch.mock.calls[before]![0].executionOptions?.model).toBe(model)
})

it("sends a card picked for another agent now on that agent, with the pick's options", async () => {
  const current = await switchingRig()
  const running = await current.workingSend()
  const queued = await current.send('For Codex', 'queue-if-active', {
    carried: { model: 'claude-opus-4-8' },
    targetSelection: { agent: 'codex', options: { model: 'gpt-6.1-sol' } }
  }).result
  if (!queued.ok || !('queued' in queued.value)) {
    throw new Error('expected the pick to queue')
  }
  expect(await current.stop()).toMatchObject({ ok: true })
  const before = current.dispatch.mock.calls.length
  expect(await current.sendNow(queued.value.queued.messageId)).toMatchObject({ ok: true })
  await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
  expect(current.dispatch.mock.calls[before]![0].executionOptions?.model).toBe('gpt-6.1-sol')
  expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
  expect(running).toBeDefined()
})

it('refuses a pick that would drop the approvals the chat asks for, in words the composer shows', async () => {
  const current = await rigOn('ask')
  const sent = current.send('On Pi', undefined, { targetSelection: { agent: 'pi' } })
  const result = await sent.result
  expect(result).toMatchObject({
    ok: false,
    refusal: { details: { reason: 'pickDropsApprovals' } }
  })
  expect(!result.ok && agentSessionRefusalNotice(result.refusal, 'send')).toBe(
    "That agent can't ask before it acts, and this chat asks for approval, so the chat stays on its agent. Your message was not sent."
  )
  expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
  expect(current.dispatch.mock.calls).toHaveLength(0)
})

it('refuses a pick to an agent that never asks from a chat with no saved mode, which asks', async () => {
  const current = await switchingRig()
  expect(current.store.getRecord(SESSION)?.permissionMode).toBeUndefined()
  const sent = current.send('On Pi', undefined, { targetSelection: { agent: 'pi' } })
  expect(await sent.result).toMatchObject({ ok: false })
  expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
})

it.each([
  ['ask', undefined, 'ask'],
  ['full-access', undefined, 'full-access'],
  ['ask', 'full-access', 'ask']
])(
  'moves a chat off Pi onto its configured %s, which a pick of %s never widens',
  async (configured, picked, committed) => {
    const base = claudeAndCodexDeclared()
    const configuredPermissionMode = vi.fn(() => ({ mode: configured, agentOverride: false }))
    rig = await createQueuedMessageTestRig({
      agent: 'claude',
      restartable: true,
      hostDeps: {
        isProviderSwitchReleased: () => gate.released,
        resolveSwitchAccountHome: async () => codexHome,
        configuredPermissionMode,
        agents: structuredAgentsDeclaringNothing([
          base.definition('claude')!,
          base.definition('codex')!,
          { ...base.definition('codex')!, agent: 'pi' }
        ])
      }
    })
    const current = rig
    await current.store.replaceSessionOptions({
      sessionId: SESSION,
      fence: current.store.getConversation(SESSION)!.currentFence,
      permissionMode: 'full-access',
      now: 1_700_000_000_000
    })
    const running = await current.workingSend()
    for (const [text, target] of [
      ['On Pi', { agent: 'pi' }],
      ['Back on Codex', { agent: 'codex', ...(picked ? { permissionMode: picked } : {}) }]
    ] as const) {
      const queued = current.send(text, 'queue-if-active', { targetSelection: target })
      expect(await queued.result).toMatchObject({ ok: true })
    }
    await current.settleAccepted(running, 'running')
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(2))
    expect(current.store.getRecord(SESSION)).toMatchObject({ provider: 'pi' })
    expect(current.store.getRecord(SESSION)?.permissionMode).toBeUndefined()
    await current.settleAccepted(current.dispatch.mock.calls[1]![0].clientMessageId, 'on-pi')
    await eventually(() => expect(current.store.getRecord(SESSION)?.provider).toBe('codex'))
    expect(current.store.getRecord(SESSION)?.permissionMode).toBe(committed)
    expect(configuredPermissionMode).toHaveBeenCalledWith('codex', expect.anything())
  }
)
