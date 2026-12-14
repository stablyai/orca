import { afterEach, describe, expect, it, vi } from 'vitest'
import type { StructuredAgentSessionTargetSelection } from '../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_SESSION as SESSION,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { claudeAndCodexDeclared } from '../../providers/testing/structured-agent-session-adapter-router.test-fixture'
import { StructuredAgentRegistry } from '../../providers/structured-agent-registry'

vi.mock(
  '../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release',
  () => ({ isAgentSessionProviderSwitchReleased: () => false })
)

const claudeHome = { variable: 'CLAUDE_CONFIG_DIR', path: '/private-fixture/claude' } as const
const codexHome = { variable: 'CODEX_HOME', path: '/private-fixture/codex' } as const

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  vi.restoreAllMocks()
  await rig?.dispose()
  rig = undefined
})

// A third declared agent, so a staged pick can name neither the chat's agent nor the switch's.
function withThirdAgent(): StructuredAgentRegistry {
  const declared = claudeAndCodexDeclared().registrations()
  const codex = declared.find((registration) => registration.definition.agent === 'codex')!
  return new StructuredAgentRegistry([
    ...declared,
    { ...codex, definition: { ...codex.definition, agent: 'opencode' } }
  ])
}

async function createIdleRig(options: {
  botHome: boolean
  hasOpenDispatch?: () => boolean
  thirdAgent?: boolean
}): Promise<QueuedMessageTestRig> {
  rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    hostDeps: {
      isProviderSwitchReleased: () => false,
      isBotHome: () => options.botHome,
      resolveSwitchAccountHome: async (agent) => (agent === 'codex' ? codexHome : claudeHome),
      ...(options.thirdAgent ? { agents: withThirdAgent() } : {}),
      ...(options.hasOpenDispatch ? { hasOpenDispatch: options.hasOpenDispatch } : {})
    }
  })
  const first = await rig.workingSend()
  await rig.settleAccepted(first, 'first')
  return rig
}

async function stageTarget(
  current: QueuedMessageTestRig,
  targetSelection: StructuredAgentSessionTargetSelection | null
) {
  const clientOperationId = hostTestOperationId()
  return current.host.mutations.setTargetSelection(QUEUED_RIG_CALLER, {
    envelope: {
      ...current.envelope(
        { targetSelection },
        'agentSession.setTargetSelection',
        clientOperationId
      ),
      expectedRuntimeFence: current.store.getConversation(SESSION)!.currentFence
    },
    targetSelection
  })
}

describe('bot chat provider switch before general release', () => {
  it('stages a pick in a bot chat and switches on the next non-composer wake', async () => {
    const current = await createIdleRig({ botHome: true })
    const before = current.dispatch.mock.calls.length

    expect(await stageTarget(current, { agent: 'codex' })).toMatchObject({
      ok: true,
      value: { stagedTargetSelection: { agent: 'codex' } }
    })
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')

    const wake = await current.send('Mail from another bot', undefined, { internal: true }).result
    expect(wake).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
    expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
    expect(current.store.getRecord(SESSION)?.stagedTargetSelection).toBeUndefined()
  })

  it('refuses staging outside a bot chat while switching is unreleased', async () => {
    const current = await createIdleRig({ botHome: false })

    expect(await stageTarget(current, { agent: 'codex' })).toMatchObject({
      ok: false,
      refusal: { details: { reason: 'hostDisabled' } }
    })
    expect(current.store.getRecord(SESSION)?.stagedTargetSelection).toBeUndefined()
  })

  it('queues a bot chat pick and refuses Send now and Send all while a worker task is open', async () => {
    let owed = true
    const current = await createIdleRig({ botHome: true, hasOpenDispatch: () => owed })

    const queue = async (text: string) => {
      const queued = await current.send(text, undefined, { targetSelection: { agent: 'codex' } })
        .result
      if (!queued.ok || !('queued' in queued.value)) {
        throw new Error('expected a queued pick')
      }
      return queued.value.queued.messageId
    }
    // Two cards, so the queue has a real batch revision for Send all.
    const messageIds = [await queue('Queued while owed'), await queue('Second while owed')]
    const workerTaskOpen = {
      ok: false,
      refusal: { code: 'agent_session_operation_invalid', details: { reason: 'workerTaskOpen' } }
    }
    expect(await current.sendNow(messageIds[0]!)).toMatchObject(workerTaskOpen)

    const page = await current.host.history({ sessionId: SESSION, direction: 'tail' })
    const queuedNow = page.ok ? page.page.queuedMessages : undefined
    const revision = queuedNow?.[0]?.batchRevision
    if (queuedNow?.length !== 2 || typeof revision !== 'string') {
      throw new Error('expected two queued picks with a batch revision')
    }
    const sendAll = () => {
      const batch = { revision, messageIds }
      return current.host.queuedMessagesSendAll(QUEUED_RIG_CALLER, {
        envelope: {
          ...current.envelope(
            { batch },
            'agentSession.queuedMessagesSendAll',
            hostTestOperationId()
          ),
          expectedRuntimeFence: current.store.getConversation(SESSION)!.currentFence
        },
        batch
      })
    }
    expect(await sendAll()).toMatchObject(workerTaskOpen)
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')

    owed = false
    const deliveries = current.dispatch.mock.calls.length
    expect(await sendAll()).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls.length).toBeGreaterThan(deliveries))
    expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
  })

  it('drops a staged pick when the chat switches agents directly', async () => {
    const current = await createIdleRig({ botHome: true, thirdAgent: true })
    expect(await stageTarget(current, { agent: 'codex' })).toMatchObject({ ok: true })

    expect(
      await current.host.switchChatProvider(SESSION, { provider: 'claude', model: 'opus' })
    ).toMatchObject({ ok: true })
    expect(current.store.getRecord(SESSION)?.stagedTargetSelection).toBeUndefined()

    // A pick of a third agent (opencode) is kept by the claude-to-codex commit; only the drop clears it.
    expect(await stageTarget(current, { agent: 'opencode' })).toMatchObject({ ok: true })
    expect(current.store.getRecord(SESSION)?.stagedTargetSelection).toMatchObject({
      agent: 'opencode'
    })
    expect(await current.host.switchChatProvider(SESSION, { provider: 'codex' })).toMatchObject({
      ok: true
    })
    expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
    expect(current.store.getRecord(SESSION)?.stagedTargetSelection).toBeUndefined()
  })
})
