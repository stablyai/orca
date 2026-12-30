import { structuredAgentsDeclaringNothing } from '../../providers/testing/structured-agent-session-adapter-router.test-fixture'
import { afterEach, expect, it, vi } from 'vitest'
import { CLAUDE_STRUCTURED_AGENT } from '../../../../claude/structured/claude-structured-agent-definition'
import { MISTRAL_VIBE_LAUNCH_SPEC } from '../../../../mistral-vibe/mistral-vibe-acp-launch-spec'
import { acpStructuredAgentDefinition } from '../../../../acp/session/acp-structured-agent-definitions'
import { agentSessionRefusalFailure } from '../../../../../shared/agent-session/failures/agent-session-write-failure'
import {
  agentSessionWriteNoticeEnglish,
  agentSessionWriteNoticeParts
} from '../../../../../shared/agent-session/failures/agent-session-refusal-notice'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { HOST_TEST_SESSION as SESSION } from './structured-agent-session-host-test-data.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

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
it('refuses a pick that would drop the approvals the chat asks for, in words the composer shows', async () => {
  const current = await rigOn('ask')
  const sent = current.send('On Pi', undefined, { targetSelection: { agent: 'pi' } })
  const result = await sent.result
  expect(result).toMatchObject({
    ok: false,
    refusal: { details: { reason: 'pickDropsApprovals' } }
  })
  expect(
    !result.ok &&
      agentSessionWriteNoticeEnglish(
        agentSessionWriteNoticeParts(agentSessionRefusalFailure(result.refusal), 'send')
      )
  ).toBe(
    "That agent can't ask before it acts, and this chat asks for approval, so the chat stays on its agent. Your message was not sent."
  )
  expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
  expect(current.dispatch.mock.calls).toHaveLength(0)
})
