import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PluginCapabilityKind } from '../../../shared/plugins/capabilities/plugin-capabilities'
import type { PluginWorkerHandle } from '../workers/parent-process/plugin-host-process-types'
import type { PluginActiveAgent } from '../workers/host-api/plugin-active-agent-projection'
import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'
import { deliverPluginEventToWorker } from '../events/plugin-event-delivery'
import { workspaceChangedPayloadSchema } from '../../../shared/plugins/events/plugin-events'
import type { PluginPanelPush } from '../../../shared/plugins/workers/plugin-panel-bridge-protocol'
import { PluginPanelBridge } from '../panels/plugin-panel-bridge'
import { executePluginHostCall } from '../workers/host-api/plugin-host-methods'
import type { PluginHostServices } from '../workers/host-api/plugin-host-method-bindings'
import type { PluginRuntimeDelegate } from '../workers/host-api/plugin-host-service-bindings'
import { watchPluginWorkspaceContext } from './plugin-runtime-binding'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test double standing in for a large host type; it carries only the fields the code under test reads.
const fake = <T>(partial: unknown): T => partial as T

const ACTIVE_AGENT: NonNullable<PluginActiveAgent> = {
  surface: 'terminal',
  orcaSessionId: 'orca-1',
  providerSessionId: 'prov-1',
  terminalId: 'term_1',
  agent: 'claude'
}
const CONTEXT = { branch: 'main', displayName: 'W', terminals: [], activeAgent: ACTIVE_AGENT }
const WITHOUT_AGENT_READ = { ...ACTIVE_AGENT, providerSessionId: null, agent: null }
const READ: PluginCapabilityKind[] = ['workspace:read']
const READ_AGENT: PluginCapabilityKind[] = ['workspace:read', 'agent:read']

describe('activeAgent per recipient', () => {
  it('workspace.readContext hides provider identity without agent:read', async () => {
    const services = fake<PluginHostServices>({
      resolveActiveWorktreeContext: async () => ({
        worktreeId: 'w',
        branch: 'main',
        displayName: 'W'
      }),
      listWorktreeTerminals: async () => [],
      resolveActiveAgent: () => ACTIVE_AGENT
    })
    const call = (grantedCapabilities: PluginCapabilityKind[]) =>
      executePluginHostCall({
        pluginId: 'test.plugin',
        method: 'workspace.readContext',
        params: undefined,
        surface: 'worker',
        grantedCapabilities,
        services
      })
    expect(await call(READ)).toMatchObject({ ok: true, value: { activeAgent: WITHOUT_AGENT_READ } })
    expect(await call(READ_AGENT)).toMatchObject({ ok: true, value: { activeAgent: ACTIVE_AGENT } })
  })

  it('a worker gets the same gate, dev emit included', async () => {
    const deliverEvent = vi.fn()
    const deliver = (granted: PluginCapabilityKind[]) =>
      deliverPluginEventToWorker(
        fake<ValidDiscoveredPlugin>({ pluginKey: 'dev.test' }),
        'workspace.changed',
        { context: CONTEXT },
        {
          ensureWorker: async () => fake<PluginWorkerHandle>({ deliverEvent }),
          grantedCapabilities: () => granted
        }
      )
    await deliver(READ)
    await deliver(READ_AGENT)
    expect(deliverEvent.mock.calls.map(([, payload]) => payload.context.activeAgent)).toEqual([
      WITHOUT_AGENT_READ,
      ACTIVE_AGENT
    ])
  })

  it('a panel gets the gate on publish and on replay', async () => {
    const delegate = fake<PluginRuntimeDelegate>({
      resolveActiveWorktreeContext: async () => ({
        worktreeId: 'w',
        branch: 'main',
        displayName: 'W'
      }),
      listTerminals: async () => ({ terminals: [] }),
      resolveActiveAgent: () => ACTIVE_AGENT
    })
    const grants = new Map<string, PluginCapabilityKind[]>([
      ['a:read', READ],
      ['b:agent', READ_AGENT]
    ])
    const bridge = new PluginPanelBridge({
      findApprovedPlugin: () => fake<ValidDiscoveredPlugin>({}),
      grantedCapabilities: (key) => grants.get(key) ?? null,
      ensureWorker: async () => fake<PluginWorkerHandle>({}),
      runningWorker: () => null,
      log: () => () => {},
      runtimeDelegate: () => delegate
    })
    const seen: Record<string, PluginPanelPush[]> = { 'a:read': [], 'b:agent': [] }
    for (const [key, id] of [
      ['a:read', 'p1'],
      ['b:agent', 'p2']
    ] as const) {
      bridge.open({ id, surface: 'panel', contributionId: 'c' }, key, (push) =>
        seen[key]!.push(push)
      )
      bridge.subscribe(key, id, 'workspace.changed')
    }
    await vi.waitFor(() => expect(seen['a:read']).toHaveLength(1))
    await vi.waitFor(() => expect(seen['b:agent']).toHaveLength(1))
    bridge.publishEvent('workspace.changed', { context: CONTEXT })
    const agents = (key: string) =>
      seen[key]!.map((push) =>
        push.kind === 'event'
          ? workspaceChangedPayloadSchema.parse(push.payload).context?.activeAgent
          : undefined
      )
    expect(agents('a:read')).toEqual([WITHOUT_AGENT_READ, WITHOUT_AGENT_READ])
    expect(agents('b:agent')).toEqual([ACTIVE_AGENT, ACTIVE_AGENT])
  })
})

describe('workspace.changed for the focused agent', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  function watch() {
    let activeAgent: typeof ACTIVE_AGENT | null = null
    let focusedTab = 'one'
    const emitted: unknown[] = []
    const triggers = new Set<() => void>()
    const sessionListeners = new Set<() => void>()
    const delegate = fake<PluginRuntimeDelegate>({
      resolveActiveWorktreeContext: async () => ({
        worktreeId: 'w',
        branch: 'main',
        displayName: focusedTab
      }),
      listTerminals: async () => ({ terminals: [] }),
      resolveActiveAgent: () => activeAgent
    })
    watchPluginWorkspaceContext({
      delegate,
      events: { wantsEvent: () => true, emitEvent: (_event, payload) => emitted.push(payload) },
      onSessionWritten: (listener) => {
        sessionListeners.add(listener)
        return () => sessionListeners.delete(listener)
      },
      onStateWritten: () => () => {},
      identityTriggers: [
        (notify) => {
          triggers.add(notify)
          return () => triggers.delete(notify)
        }
      ],
      delayMs: 5
    })
    const settle = () => vi.advanceTimersByTimeAsync(40)
    return {
      emitted,
      sessionWrite: async () => {
        sessionListeners.forEach((listener) => listener())
        await settle()
      },
      identityEvent: async () => {
        triggers.forEach((notify) => notify())
        await settle()
      },
      setAgent: (next: typeof ACTIVE_AGENT | null) => (activeAgent = next),
      setTab: (next: string) => (focusedTab = next)
    }
  }

  it('emits on a tab switch and on an identity change, and stays quiet when nothing changed', async () => {
    const w = watch()
    await w.sessionWrite()
    expect(w.emitted).toHaveLength(1)
    await w.sessionWrite()
    await w.identityEvent()
    expect(w.emitted).toHaveLength(1)
    w.setAgent(ACTIVE_AGENT)
    await w.identityEvent()
    expect(w.emitted).toHaveLength(2)
    w.setAgent({ ...ACTIVE_AGENT, providerSessionId: 'prov-2' })
    await w.identityEvent()
    expect(w.emitted).toHaveLength(3)
    await w.identityEvent()
    expect(w.emitted).toHaveLength(3)
    w.setTab('two')
    await w.sessionWrite()
    expect(w.emitted).toHaveLength(4)
  })
})
