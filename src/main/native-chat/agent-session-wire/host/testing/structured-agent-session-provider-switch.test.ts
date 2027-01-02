import { agentSessionRefusalError } from '#shared/agent-session/failures/agent-session-wire-refusals'
import { AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION } from '#shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import { stageTarget } from './structured-agent-session-staged-target.test-fixture'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { acpStructuredAgentDefinition } from '../../../../acp/session/acp-structured-agent-definitions'
import { acpLaunchSpecFor } from '../../../../agent-acp/acp-launch-registry'
import { createAgentModelCatalogService } from '../../../agent-model-catalog/agent-model-catalog-service'
import { AgentModelCatalogStore } from '../../../agent-model-catalog/agent-model-catalog-store'
import { claudeAndCodexDeclared } from '../../providers/testing/structured-agent-session-adapter-router.test-fixture'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD
} from './structured-agent-session-host-test-data.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

vi.mock(
  '#shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release',
  () => ({ isAgentSessionProviderSwitchReleased: () => true })
)

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  await rig?.dispose()
  rig = undefined
})

const claudeHome = { variable: 'CLAUDE_CONFIG_DIR', path: '/private-fixture/claude' } as const
const codexHome = { variable: 'CODEX_HOME', path: '/private-fixture/codex' } as const
const opencodeHome = { kind: 'opencode', locator: { kind: 'unmanaged' } } as const

function currentFence(current: QueuedMessageTestRig): number {
  return current.store.getConversation(SESSION)!.currentFence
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

async function createRig(publishName: (workspaceId: string, sessionId: string) => void) {
  rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    hostDeps: {
      isProviderSwitchReleased: () => true,
      resolveSwitchAccountHome: async (agent) => (agent === 'codex' ? codexHome : claudeHome),
      conversationNaming: {
        publishName,
        activeSessionIds: () => [],
        failure: () => undefined,
        failureOutput: () => null,
        regenerate: () => false,
        setUserName: async () => null,
        setProviderName: async () => false
      }
    }
  })
  return rig
}

const pick = {
  sessionId: SESSION,
  agent: 'codex',
  model: 'gpt-5.4',
  effort: 'high',
  operationId: 'selection'
}
const authority = {
  checkOwner: () => {},
  defaultMatches: () => false,
  readCatalog: async () => ({
    origin: 'probe' as const,
    fetchedAt: 1,
    models: [
      {
        id: 'gpt-5.4',
        label: 'GPT',
        isDefault: true,
        efforts: [
          { value: 'high', label: 'High' },
          { value: 'low', label: 'Low' }
        ]
      }
    ]
  })
}

describe('in-chat harness switching invariants', () => {
  it('confirms both saved choices on the live idle child before its next turn', async () => {
    const live = new Map<string, string>()
    rig = await createQueuedMessageTestRig({
      restartable: true,
      attach: { accountHome: codexHome },
      wrapAdapter: (adapter) => ({
        ...adapter,
        canSetOptionWhileIdle: () => true,
        setOption: async ({ key, value }) => {
          live.set(key, value)
        }
      })
    })
    const current = rig
    const first = await current.workingSend()
    await current.settleAccepted(first, 'one')
    await eventually(() =>
      expect(
        current.host.collaboratorsForTests().conversationDelivery.loop.isRunning(SESSION)
      ).toBe(false)
    )
    await current.host.mutations.setAgent(pick, authority)
    await eventually(() =>
      expect(Object.fromEntries(live)).toEqual({ model: 'gpt-5.4', effort: 'high' })
    )
    expect(current.store.getRecord(SESSION)?.options).toMatchObject({
      model: 'gpt-5.4',
      effort: 'high'
    })
  })

  it('keeps the chat account for same-agent edits even when the default belongs to another account', async () => {
    const pinned = { ...codexHome, path: '/private-fixture/other-codex' }
    rig = await createQueuedMessageTestRig({
      attach: { accountHome: pinned },
      hostDeps: {
        resolveSwitchAccountHome: async (agent) => (agent === 'codex' ? codexHome : claudeHome)
      }
    })
    await rig.host.mutations.setAgent(pick, authority)
    expect(rig.store.getRecord(SESSION)).toMatchObject({
      accountHome: pinned,
      options: { effort: 'high' }
    })
    await expect(
      rig.host.mutations.setAgent(
        { ...pick, effort: undefined },
        {
          ...authority,
          readCatalog: async () => ({
            origin: 'probe' as const,
            fetchedAt: 1,
            models: [{ id: 'gpt-5.4', label: 'GPT', isDefault: true, efforts: [] }]
          })
        }
      )
    ).rejects.toThrow(/effort/)
    expect(rig.store.getRecord(SESSION)?.options?.effort).toBe('high')
  })

  it('keeps exit evidence when the outgoing provider loses its outcome during eviction', async () => {
    rig = await createQueuedMessageTestRig({
      agent: 'claude',
      restartable: true,
      hostDeps: { resolveSwitchAccountHome: async () => codexHome },
      wrapAdapter: (adapter) => ({
        ...adapter,
        disposeSession: async (_sessionId, observe) => {
          observe?.({ outcomeLost: true })
          return true
        }
      })
    })
    const current = rig
    const first = await current.workingSend()
    await current.settleAccepted(first, 'one')
    await eventually(() =>
      expect(
        current.host.collaboratorsForTests().conversationDelivery.loop.isRunning(SESSION)
      ).toBe(false)
    )
    const fence = currentFence(current)
    await expect(current.host.mutations.setAgent(pick, authority)).rejects.toThrow(/changed/)
    expect(current.store.getRecord(SESSION)).toMatchObject({
      provider: 'claude',
      lease: {
        runtimeFence: fence + 1,
        claimStatus: 'released',
        deathEvidence: { ownerFence: fence }
      }
    })
  })

  it('keeps history and one divider across an immediate switch, same-agent edit and restart', async () => {
    const current = await createRig(vi.fn())
    const first = await current.workingSend()
    await expect(current.host.mutations.setAgent(pick, authority)).rejects.toThrow(
      /finish its work/
    )
    await appendAssistantReply(current, 'claude', 'Original Claude context.', 'turn-1')
    await current.settleAccepted(first, 'one')
    await eventually(() =>
      expect(
        current.host.collaboratorsForTests().conversationDelivery.loop.isRunning(SESSION)
      ).toBe(false)
    )
    const fence = currentFence(current)
    await expect(current.host.mutations.setAgent(pick, authority)).resolves.toMatchObject({
      status: 'applied',
      current: { agent: 'codex', model: 'gpt-5.4', effort: 'high' }
    })
    const switched = current.store.getRecord(SESSION)!
    expect(switched.accountHome).toEqual(codexHome)
    expect(switched.lease.runtimeFence).toBe(fence + 2)
    expect(switched.lease.claimStatus).toBe('released')
    expect(switched.providerHandoff?.fromProvider).toBe('claude')
    await expect(
      current.host.mutations.setAgent({ ...pick, effort: 'invalid' }, authority)
    ).rejects.toThrow(/effort/)
    expect(current.store.getRecord(SESSION)?.options?.effort).toBe('high')
    const edit = { ...pick, effort: 'low', operationId: 'edit' }
    await expect(current.host.mutations.setAgent(edit, authority)).resolves.toMatchObject({
      status: 'applied'
    })
    await expect(
      current.host.mutations.setAgent({ ...edit, operationId: 'repeat' }, authority)
    ).resolves.toMatchObject({ status: 'unchanged' })
    await current.crashRestartHostFromDisk()
    const saved = current.store.getRecord(SESSION)!
    expect(saved.options).toMatchObject({ model: 'gpt-5.4', effort: 'low' })
    expect(saved.providerHandleChain).toEqual(switched.providerHandleChain)
    expect(saved.lease.runtimeFence).toBe(fence + 2)
    const history = await current.host.history({ sessionId: SESSION, direction: 'tail' })
    if (!history.ok) {
      throw new Error('history refused')
    }
    const bodies = history.page.items.map((item) => item.body)
    expect(
      bodies.filter(
        (body) =>
          body.kind === 'status' &&
          body.presentation === AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION
      )
    ).toHaveLength(1)
    expect(bodies.filter((body) => body.kind === 'message' && body.role === 'user')).toHaveLength(1)
    expect(bodies).toContainEqual(
      expect.objectContaining({
        kind: 'message',
        role: 'assistant',
        blocks: [{ type: 'text', text: 'Original Claude context.' }]
      })
    )
  })

  it('reads the efforts of the requested model from a catalog that has not opened it yet', async () => {
    const agents = claudeAndCodexDeclared()
    agents.setDynamic({
      definition: acpStructuredAgentDefinition(acpLaunchSpecFor('opencode')!),
      adapter: agents.registration('codex')!.adapter
    })
    const catalog = createAgentModelCatalogService({
      store: new AgentModelCatalogStore(),
      getConversation: () => undefined,
      getRecord: () => undefined,
      drivesRecord: () => true,
      resolveAccountHome: async () => opencodeHome,
      probes: {
        opencode: async (_home, { selectedModels = [] } = {}) => ({
          origin: 'probe',
          complete: true,
          models: ['openai/first', 'openai/second'].map((id) => ({
            id,
            label: id,
            isDefault: id === 'openai/first',
            ...(selectedModels.includes(id)
              ? { efforts: [{ value: 'high', label: 'High' }] }
              : { efforts: [], effortsKnown: false as const })
          }))
        })
      }
    })
    try {
      rig = await createQueuedMessageTestRig({
        agent: 'claude',
        restartable: true,
        hostDeps: {
          agents,
          resolveSwitchAccountHome: async () => opencodeHome
        }
      })
      await rig.host.mutations.setAgent(
        { ...pick, agent: 'opencode', model: 'openai/second' },
        { ...authority, readCatalog: (query) => catalog.read(query) }
      )
      expect(rig.store.getRecord(SESSION)).toMatchObject({
        provider: 'opencode',
        options: { model: 'openai/second', effort: 'high' }
      })
    } finally {
      await catalog.stop()
    }
  })

  it('keeps the live owner and handle chain when the target loses its account or cannot ask for approval', async () => {
    rig = await createQueuedMessageTestRig({
      agent: 'claude',
      restartable: true,
      hostDeps: {
        resolveSwitchAccountHome: async () => {
          throw agentSessionRefusalError('agent_session_operation_invalid', {
            reason: 'notSignedIn'
          })
        }
      }
    })
    const before = rig.store.getRecord(SESSION)!
    await expect(rig.host.mutations.setAgent({ ...pick, agent: 'pi' }, authority)).rejects.toThrow(
      /ask before/
    )
    await expect(rig.host.mutations.setAgent(pick, authority)).rejects.toThrow(/sign in/i)
    const after = rig.store.getRecord(SESSION)!
    expect(after.provider).toBe('claude')
    expect(after.lease).toEqual(before.lease)
    expect(after.providerHandleChain).toEqual(before.providerHandleChain)
  })

  it('keeps the outgoing agent when stopping it outlasts what the caller waits', async () => {
    let now = NOW
    rig = await createQueuedMessageTestRig({
      agent: 'claude',
      restartable: true,
      now: () => now,
      hostDeps: { resolveSwitchAccountHome: async () => codexHome },
      wrapAdapter: (adapter) => ({
        ...adapter,
        disposeSession: async () => {
          now += 60_000
          return true
        }
      })
    })
    await expect(rig.host.mutations.setAgent(pick, authority)).rejects.toThrow(/took too long/)
    expect(rig.store.getRecord(SESSION)?.provider).toBe('claude')
  })

  it('preserves a composer choice admitted during the account and listing lookup', async () => {
    const current = await createRig(vi.fn())
    const staged = { agent: 'codex', options: { model: 'other' } }
    await expect(
      current.host.mutations.setAgent(pick, {
        ...authority,
        readCatalog: async () => {
          await stageTarget(current, staged)
          return authority.readCatalog()
        }
      })
    ).rejects.toThrow(/staged/)
    expect(current.store.getRecord(SESSION)).toMatchObject({
      provider: 'claude',
      stagedTargetSelection: staged
    })
  })

  it('mints a fresh providerContextBoundary on Claude -> Codex -> Claude after a Codex turn', async () => {
    const publishName = vi.fn()
    const current = await createRig(publishName)
    const firstId = await current.workingSend()
    await appendAssistantReply(current, 'claude', 'Original Claude context.', 'turn-1')
    await current.settleAccepted(firstId, 'one')

    const b1 = current.dispatch.mock.calls.length
    expect(
      await current.send('On Codex', undefined, { targetSelection: { agent: 'codex' } }).result
    ).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(b1 + 1))
    expect(publishName).toHaveBeenCalledTimes(1)
    expect(publishName).toHaveBeenLastCalledWith(
      current.store.getRecord(SESSION)!.location.workspaceId,
      SESSION
    )
    const codexBoundary = current.store.getRecord(SESSION)?.providerContextBoundary?.operationId
    await current.settleAccepted(current.dispatch.mock.calls[b1]![0].clientMessageId, 'two')

    const b2 = current.dispatch.mock.calls.length
    expect(
      await current.send('Back on Claude', undefined, {
        fence: currentFence(current),
        targetSelection: { agent: 'claude' }
      }).result
    ).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(b2 + 1))
    expect(publishName).toHaveBeenCalledTimes(2)
    const claudeBoundary = current.store.getRecord(SESSION)?.providerContextBoundary?.operationId
    expect(claudeBoundary).toBeTruthy()
    expect(claudeBoundary).not.toBe(codexBoundary)
  })
})
