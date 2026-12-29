import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PluginCapabilityKind } from '#shared/plugins/capabilities/plugin-capabilities'
import type { PluginWorkerHandle } from '../workers/parent-process/plugin-host-process-types'
import type { PluginActiveAgent } from '../workers/host-api/plugin-active-agent-projection'
import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'
import { deliverPluginEventToWorker } from '../events/plugin-event-delivery'
import { workspaceChangedPayloadSchema } from '#shared/plugins/events/plugin-events'
import type { PluginPanelPush } from '#shared/plugins/workers/plugin-panel-bridge-protocol'
import { PluginPanelBridge } from '../panels/plugin-panel-bridge'
import { executePluginHostCall } from '../workers/host-api/plugin-host-methods'
import type { PluginHostServices } from '../workers/host-api/plugin-host-method-bindings'
import type { PluginRuntimeDelegate } from '../workers/host-api/plugin-host-service-bindings'
import { watchPluginWorkspaceContext, type PluginIdentityChange } from './plugin-workspace-watch'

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
      resolveActiveAgent: () => ({ activeAgent: ACTIVE_AGENT, target: {} })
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

  it('a worker gets the same gate, dev emit included, and nothing when the payload is malformed', async () => {
    const delivered: unknown[] = []
    const deliver = (granted: PluginCapabilityKind[], payload: unknown) =>
      deliverPluginEventToWorker(
        fake<ValidDiscoveredPlugin>({ pluginKey: 'dev.test' }),
        'workspace.changed',
        payload,
        {
          ensureWorker: async () =>
            fake<PluginWorkerHandle>({
              deliverEvent: (_event: string, body: unknown) => delivered.push(body)
            }),
          grantedCapabilities: () => granted
        }
      )
    await deliver(READ, { context: CONTEXT })
    await deliver(READ_AGENT, { context: CONTEXT })
    await deliver(READ, { context: { ...CONTEXT, activeAgent: { surface: 'nope' } } })
    expect(delivered).toEqual([
      { context: { ...CONTEXT, activeAgent: WITHOUT_AGENT_READ } },
      { context: CONTEXT }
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
      resolveActiveAgent: () => ({ activeAgent: ACTIVE_AGENT, target: {} })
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

  const CHAT: NonNullable<PluginActiveAgent> = {
    surface: 'chat',
    orcaSessionId: 'orca-chat',
    providerSessionId: null,
    terminalId: null,
    agent: 'claude'
  }

  /** One workspace whose name and terminals never change: only its focused tab and agent do. */
  function watch(options: { listening?: boolean; gates?: (Promise<void> | undefined)[] } = {}) {
    let activeAgent: PluginActiveAgent | null | undefined = ACTIVE_AGENT
    let target = { tabId: 'tab1', leafId: 'leaf1' }
    let listening = options.listening ?? true
    let displayName = 'W'
    const emitted: unknown[] = []
    const triggers = new Set<(change?: PluginIdentityChange) => void>()
    const sessionListeners = new Set<() => void>()
    const delegate = fake<PluginRuntimeDelegate>({
      resolveActiveWorktreeContext: async () => {
        // The read sees the workspace as it is when it starts, however long it then takes.
        const seen = displayName
        await options.gates?.shift()
        return { worktreeId: 'w', branch: 'main', displayName: seen, executionHostId: 'local' }
      },
      listTerminals: async () => ({ terminals: [] }),
      resolveActiveAgent: () => ({ activeAgent, target })
    })
    const stop = watchPluginWorkspaceContext({
      delegate,
      events: {
        wantsEvent: () => listening,
        emitEvent: (_event, payload) => emitted.push(payload)
      },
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
      delayMs: 150,
      identityDelayMs: 25
    })
    return {
      emitted,
      stop,
      sessionWrite: () => sessionListeners.forEach((listener) => listener()),
      notify: (change?: PluginIdentityChange) => triggers.forEach((notify) => notify(change)),
      listen: (next: boolean) => (listening = next),
      rename: (next: string) => (displayName = next),
      setAgent: (next: PluginActiveAgent | null | undefined) => (activeAgent = next),
      setTarget: (next: { tabId: string; leafId: string }) => (target = next),
      settle: () => vi.advanceTimersByTimeAsync(200)
    }
  }

  it('emits a tab switch from the live rows alone, then stays quiet while nothing changed', async () => {
    const w = watch()
    w.sessionWrite()
    await w.settle()
    expect(w.emitted).toHaveLength(1)
    w.notify({ worktreeId: 'w' })
    await w.settle()
    expect(w.emitted).toHaveLength(1)
    w.setAgent(CHAT)
    w.notify({ worktreeId: 'w' })
    // Faster than the session debounce a persisted write would wait for.
    await vi.advanceTimersByTimeAsync(60)
    expect(w.emitted).toHaveLength(2)
    expect(w.emitted[1]).toMatchObject({ context: { displayName: 'W', activeAgent: CHAT } })
    w.setAgent({ ...CHAT, providerSessionId: 'prov-2' })
    w.notify({ worktreeId: 'w' })
    await w.settle()
    expect(w.emitted).toHaveLength(3)
  })

  it('arms nothing while no plugin listens, and starts from the first identity change after one does', async () => {
    const w = watch({ listening: false })
    w.sessionWrite()
    w.notify({ worktreeId: 'w' })
    expect(vi.getTimerCount()).toBe(0)
    w.listen(true)
    w.setAgent({ ...ACTIVE_AGENT, providerSessionId: 'prov-9' })
    w.notify({ paneKey: 'tab1:leaf1' })
    await w.settle()
    expect(w.emitted).toEqual([
      {
        context: expect.objectContaining({
          activeAgent: expect.objectContaining({ providerSessionId: 'prov-9' })
        })
      }
    ])
  })

  it('emits an agent that returns after the last listener left and came back', async () => {
    const w = watch()
    w.sessionWrite()
    await w.settle()
    expect(w.emitted).toHaveLength(1)
    w.listen(false)
    w.setAgent(null)
    w.notify({ paneKey: 'tab1:leaf1' })
    await w.settle()
    // A panel reopened here is replayed the plain shell by its own bridge, not by the watcher.
    w.listen(true)
    w.setAgent(ACTIVE_AGENT)
    w.notify({ paneKey: 'tab1:leaf1' })
    await w.settle()
    expect(w.emitted).toHaveLength(2)
    expect(w.emitted[1]).toMatchObject({ context: { activeAgent: ACTIVE_AGENT } })
  })

  it('emits when an unknown agent becomes known to be none', async () => {
    const watcher = watch()
    watcher.setAgent(undefined)
    watcher.sessionWrite()
    await watcher.settle()
    watcher.setAgent(null)
    watcher.notify()
    await watcher.settle()
    expect(watcher.emitted).toEqual([
      { context: { branch: 'main', displayName: 'W', terminals: [], workspaceId: 'w' } },
      {
        context: {
          branch: 'main',
          displayName: 'W',
          terminals: [],
          workspaceId: 'w',
          activeAgent: null
        }
      }
    ])
    watcher.stop()
  })

  it('drops a read still running when its last listener left', async () => {
    let release = (): void => {}
    const gate = new Promise<void>((resolve) => (release = resolve))
    const watcher = watch({ gates: [gate] })
    watcher.sessionWrite()
    await watcher.settle()
    watcher.listen(false)
    watcher.rename('Next')
    watcher.sessionWrite()
    watcher.listen(true)
    release()
    await watcher.settle()
    expect(watcher.emitted).toEqual([])
    watcher.stop()
  })

  it('skips changes that do not touch the focused pane', async () => {
    const w = watch()
    w.sessionWrite()
    await w.settle()
    w.setAgent({ ...ACTIVE_AGENT, providerSessionId: 'prov-3' })
    w.notify({ paneKey: 'tab2:leaf9' })
    w.notify({ worktreeId: 'other' })
    w.notify({ sessionIds: ['some-chat'] })
    expect(vi.getTimerCount()).toBe(0)
    w.notify({ paneKey: 'tab1:leaf1' })
    await w.settle()
    expect(w.emitted).toHaveLength(2)
  })

  it('follows the focus to a pane that reads the same as the last one', async () => {
    const w = watch()
    w.setAgent(null)
    w.sessionWrite()
    await w.settle()
    w.setTarget({ tabId: 'tab2', leafId: 'leaf2' })
    w.notify({ worktreeId: 'w' })
    await w.settle()
    expect(w.emitted).toHaveLength(1)
    w.setAgent(ACTIVE_AGENT)
    w.notify({ paneKey: 'tab2:leaf2' })
    await w.settle()
    expect(w.emitted).toHaveLength(2)
    expect(w.emitted[1]).toMatchObject({ context: { activeAgent: ACTIVE_AGENT } })
  })

  it('never lets a slow older read overwrite a newer one, or answer after dispose', async () => {
    let releaseFirst = (): void => {}
    let releaseThird = (): void => {}
    const first = new Promise<void>((resolve) => (releaseFirst = resolve))
    const third = new Promise<void>((resolve) => (releaseThird = resolve))
    const w = watch({ gates: [first, undefined, third] })
    w.sessionWrite()
    await vi.advanceTimersByTimeAsync(160)
    w.rename('new')
    w.sessionWrite()
    await vi.advanceTimersByTimeAsync(160)
    releaseFirst()
    await vi.advanceTimersByTimeAsync(10)
    expect(w.emitted).toEqual([{ context: expect.objectContaining({ displayName: 'new' }) }])
    w.rename('later')
    w.sessionWrite()
    await vi.advanceTimersByTimeAsync(160)
    w.stop()
    releaseThird()
    await vi.advanceTimersByTimeAsync(10)
    expect(w.emitted).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(0)
  })
})
