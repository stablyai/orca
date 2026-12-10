import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeHostStatusSnapshot } from '../../../shared/remote-runtime/host-status/runtime-host-status'
import type { subscribeRuntimeEnvironment } from '../../ipc/runtime-environments/requests/runtime-environment-transport-routing'
import { advanceRuntimeEnvironmentTransportGeneration } from '../../ipc/runtime-environments/connections/runtime-environment-transport-generation'
import { setPluginHookRunner } from './plugin-hook-dispatch'
import { installRemoteAgentToolHookBridge } from './remote-agent-tool-hook-bridge'

type Callbacks = Parameters<typeof subscribeRuntimeEnvironment>[5]
type FakeStream = { env: string; callbacks: Callbacks; closed: boolean }
type FakeState = {
  snapshots: RuntimeHostStatusSnapshot[]
  streams: FakeStream[]
  defer: boolean
  release: (() => void)[]
  publish: (snapshot: RuntimeHostStatusSnapshot) => void
}
const fake = vi.hoisted((): FakeState => {
  return { snapshots: [], streams: [], defer: false, release: [], publish: () => {} }
})
vi.mock('../../ipc/runtime-environments/catalog/runtime-environment-registry-root', () => ({
  getRuntimeEnvironmentRegistryRoot: () => '/isolated'
}))
vi.mock(
  '../../ipc/runtime-environments/connectivity/runtime-environment-manual-disconnect',
  () => ({ isRuntimeEnvironmentManuallyDisconnected: () => false })
)
vi.mock(
  '../../ipc/runtime-environments/connections/runtime-environment-request-connections',
  () => ({ getRuntimeEnvironmentStatusSnapshots: () => fake.snapshots })
)
vi.mock('../../ipc/runtime-environments/status/runtime-environment-status-owner', () => ({
  onRuntimeEnvironmentStatusPublished: (listener: typeof fake.publish) => {
    fake.publish = listener
    return () => {}
  }
}))
vi.mock('../../ipc/runtime-environments/requests/runtime-environment-transport-routing', () => ({
  subscribeRuntimeEnvironment: async (
    _root: string,
    env: string,
    _method: string,
    _params: unknown,
    _timeout: number,
    callbacks: Callbacks
  ) => {
    const stream: FakeStream = { env, callbacks, closed: false }
    fake.streams.push(stream)
    if (fake.defer) {
      await new Promise<void>((resolve) => fake.release.push(resolve))
    }
    return {
      close: () => {
        stream.closed = true
      }
    }
  }
}))

function snapshot(environmentId: string, capable = true): RuntimeHostStatusSnapshot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The bridge reads only these status fields.
  return {
    environmentId,
    verification: 'verified',
    status: { capabilities: capable ? ['orcad.agent-tool-hook-events.v1'] : [] }
  } as RuntimeHostStatusSnapshot
}
// Delivers even to a closed stream: a frame already in flight can still arrive.
function response(stream: FakeStream, result: unknown): void {
  stream.callbacks.onEvent({
    type: 'response',
    response: { id: 'request', ok: true, result, _meta: { runtimeId: 'host' } }
  })
}
function openStreams(env: string): number {
  return fake.streams.filter((stream) => stream.env === env && !stream.closed).length
}
async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await Promise.resolve()
  }
}
function call(eventId: string): unknown {
  return {
    type: 'agentToolCall',
    phase: 'before',
    eventId,
    payload: { agent: 'pi', workspaceId: null, tool: 'read', input: {} }
  }
}
function setup() {
  const received: unknown[] = []
  setPluginHookRunner({
    wants: (event) => event === 'agent.tool.before',
    run: async (_event, payload) => {
      received.push(payload)
      return { kind: 'continue', payload }
    }
  })
  const uninstall = installRemoteAgentToolHookBridge({ onChanged: () => () => {} })
  return { received, uninstall }
}
afterEach(() => {
  setPluginHookRunner(null)
  fake.snapshots = []
  fake.streams = []
  fake.defer = false
  fake.release = []
  vi.useRealTimers()
})
describe('remote agent tool hook bridge', () => {
  it('treats an end before ready as terminal until generation retirement', async () => {
    fake.snapshots = [snapshot('refused')]
    const { received, uninstall } = setup()
    await flush()
    const [first] = fake.streams
    response(first, { type: 'end' })
    fake.publish(snapshot('refused'))
    response(first, call('stale'))
    expect(fake.streams).toHaveLength(1)
    expect(received).toEqual([])
    advanceRuntimeEnvironmentTransportGeneration('refused')
    expect(fake.streams).toHaveLength(1)
    fake.publish(snapshot('refused'))
    expect(fake.streams).toHaveLength(2)
    const next = fake.streams[1]
    response(next, { type: 'ready', subscriptionId: 'new' })
    response(next, call('live'))
    expect(received).toEqual([{ agent: 'pi', workspaceId: null, tool: 'read', input: {} }])
    await flush()
    uninstall()
    expect(openStreams('refused')).toBe(0)
  })
  it('reopens after a generation change only from a fresh capable snapshot', async () => {
    fake.snapshots = [snapshot('repaired')]
    const { uninstall } = setup()
    await flush()
    advanceRuntimeEnvironmentTransportGeneration('repaired')
    expect(openStreams('repaired')).toBe(0)
    fake.publish(snapshot('repaired', false))
    expect(fake.streams).toHaveLength(1)
    fake.publish(snapshot('repaired'))
    expect(openStreams('repaired')).toBe(1)
    expect(fake.streams).toHaveLength(2)
    await flush()
    uninstall()
    expect(openStreams('repaired')).toBe(0)
  })
  it('retries failed responses after 30s, ignores dropped streams, and deduplicates across environments', async () => {
    vi.useFakeTimers()
    fake.snapshots = [snapshot('one'), snapshot('two')]
    const { received, uninstall } = setup()
    await flush()
    const [first, second] = fake.streams
    first.callbacks.onEvent({
      type: 'response',
      response: { id: 'request', ok: false, error: { code: 'failed', message: 'failed' } }
    })
    expect(first.closed).toBe(true)
    await vi.advanceTimersByTimeAsync(29_999)
    expect(fake.streams).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(fake.streams).toHaveLength(3)
    const retry = fake.streams[2]
    expect(retry.env).toBe('one')
    await flush()
    response(first, call('old'))
    response(second, { type: 'ready', subscriptionId: 'two' })
    response(retry, { type: 'ready', subscriptionId: 'retry' })
    response(second, call('same'))
    response(retry, call('same'))
    response(retry, call('different'))
    expect(received).toEqual([
      { agent: 'pi', workspaceId: null, tool: 'read', input: {} },
      { agent: 'pi', workspaceId: null, tool: 'read', input: {} }
    ])
    uninstall()
    expect(openStreams('one')).toBe(0)
    expect(openStreams('two')).toBe(0)
  })
  it('closes a stream whose handle resolves after it was dropped', async () => {
    fake.defer = true
    fake.snapshots = [snapshot('late')]
    const { uninstall } = setup()
    uninstall()
    fake.release.forEach((release) => release())
    await flush()
    expect(fake.streams).toHaveLength(1)
    expect(openStreams('late')).toBe(0)
  })
})
