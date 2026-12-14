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

async function createIdleRig(options: {
  botHome: boolean
  hasOpenDispatch?: () => boolean
}): Promise<QueuedMessageTestRig> {
  rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    hostDeps: {
      isProviderSwitchReleased: () => false,
      isBotHome: () => options.botHome,
      resolveSwitchAccountHome: async (agent) => (agent === 'codex' ? codexHome : claudeHome),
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

    const queuedPick = await current.send('Queued while owed', undefined, {
      targetSelection: { agent: 'codex' }
    }).result
    if (!queuedPick.ok || !('queued' in queuedPick.value)) {
      throw new Error('expected a queued pick')
    }
    const { messageId } = queuedPick.value.queued
    const workerTaskOpen = {
      ok: false,
      refusal: { code: 'agent_session_operation_invalid', details: { reason: 'workerTaskOpen' } }
    }
    expect(await current.sendNow(messageId)).toMatchObject(workerTaskOpen)

    const page = await current.host.history({ sessionId: SESSION, direction: 'tail' })
    if (!page.ok || page.page.queuedMessages?.length !== 1) {
      throw new Error('expected one queued pick')
    }
    const batch = {
      revision: page.page.queuedMessages[0]!.batchRevision!,
      messageIds: [messageId]
    }
    expect(
      await current.host.queuedMessagesSendAll(QUEUED_RIG_CALLER, {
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
    ).toMatchObject(workerTaskOpen)
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')

    owed = false
    const deliveries = current.dispatch.mock.calls.length
    expect(await current.sendNow(messageId)).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(deliveries + 1))
    expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
  })
})
