import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { ORCHESTRATION_CLIENT_AGENT_ASKS_RUNTIME_CAPABILITY } from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { PairedServerServersResult } from '../../../../../shared/rpc-contract/paired-server-asks-params'
import { publishHostDescriptor } from '../../../hosts/platform-probe/host-descriptor'
import { PAIRED_SERVER_ASKS_METHODS } from '../../../rpc/methods/paired-server-asks/paired-server-asks-methods'
import type { RpcContext } from '../../../rpc/core'
import type { OrchestrationWorkerServer } from '../environment-transport'
import { settlePairedServerAsksOnRemoval } from './paired-server-ask-removal'
import { announcePairedServers, refreshPairedServerAsks } from './paired-server-asks-loop'
import { pairedServerAsksFor, readServerAsksSupport } from './paired-server-asks-pull'

type Deferred = { id: string; resolve: (v: unknown) => void; reject: (e: unknown) => void }
const serversMethod = PAIRED_SERVER_ASKS_METHODS.find((m) => m.name === 'pairedServerAsks.servers')!
const okStatus = (id: string) => ({
  hostPlatform: 'linux',
  capabilities: [ORCHESTRATION_CLIENT_AGENT_ASKS_RUNTIME_CAPABILITY],
  hostDescriptor: { installationId: `inst-${id}` }
})
const srv = (id: string, pairingRevision = 1): OrchestrationWorkerServer => ({
  environmentId: id,
  name: id,
  peerFingerprint: `key-${id}`,
  pairingRevision
})
const flush = () => new Promise<void>((r) => setTimeout(r, 0))

function makeRig(count: number) {
  const servers = new Map(Array.from({ length: count }, (_, i) => [`env-${i}`, srv(`env-${i}`)]))
  const inFlight: Deferred[] = []
  const stats = { active: 0, peak: 0, started: 0 }
  const stmt = { get: () => undefined, all: () => [], run: () => undefined }
  const runtime = {
    getRuntimeId: () => 'rt-local',
    readMachineName: () => 'Local Mac',
    getOrchestrationDb: () => ({ db: { prepare: () => stmt } }),
    notifyBotsChanged: () => undefined,
    listOrchestrationWorkerServers: async () => [...servers.values()],
    resolveOrchestrationWorkerServer: async (id: string) => servers.get(id)!,
    callOrchestrationWorkerServer: (id: string, method: string) => {
      if (method !== 'status.get') {
        return Promise.resolve({})
      }
      stats.started += 1
      stats.peak = Math.max(stats.peak, ++stats.active)
      const done = (fn: (x: unknown) => void) => (x: unknown) => {
        stats.active -= 1
        fn(x)
      }
      return new Promise((res, rej) => inFlight.push({ id, resolve: done(res), reject: done(rej) }))
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub supplies only methods pairedServerAsks calls
  const ctx = { runtime } as unknown as RpcContext
  const list = async () =>
    PairedServerServersResult.parse(await serversMethod.handler({}, ctx)).servers
  const drain = async () => {
    while (inFlight.length > 0) {
      const wave = inFlight.splice(0)
      expect(wave.length).toBeLessThanOrEqual(4)
      wave.forEach((p) => p.resolve(okStatus(p.id)))
      await flush()
    }
  }
  const resolve = (id: string) => {
    const i = inFlight.findIndex((p) => p.id === id)
    if (i !== -1) {
      inFlight.splice(i, 1)[0]!.resolve(okStatus(id))
    }
    return i !== -1
  }
  const scan = (id: string) => {
    const spy = vi.spyOn(Array.prototype, 'indexOf')
    void readServerAsksSupport(runtime, servers.get(id)!, { immediate: true })
    const calls = spy.mock.calls.length
    spy.mockRestore()
    return calls
  }
  const announce = (id: string) => announcePairedServers(ctx.runtime, null, () => undefined, id)
  const remove = (id: string) => settlePairedServerAsksOnRemoval(ctx.runtime, id)
  // What a pull loop awaits before it sends and fetches the server's mail.
  const pull = (id: string) =>
    refreshPairedServerAsks(
      ctx.runtime,
      { db: ctx.runtime.getOrchestrationDb(), forceOnce: true },
      servers.get(id)!,
      null
    )
  const asks = (id: string) => pairedServerAsksFor(runtime, ctx.runtime.getOrchestrationDb(), id)
  return { servers, inFlight, stats, list, drain, resolve, scan, announce, pull, remove, asks }
}

describe('paired-server-asks support probe concurrency perf contracts', () => {
  beforeAll(() => publishHostDescriptor('rt-local', { installationId: 'inst-local' }))
  afterEach(() => vi.restoreAllMocks())
  afterAll(() => publishHostDescriptor('rt-local', null))

  it.each([5, 50])(
    'caps background list bursts at 4, joins duplicates, covers K=%i, and recovers',
    async (count) => {
      const r = makeRig(count)
      const first = await r.list()
      expect([first.length, first.every((x) => x.supported === null)]).toEqual([count, true])
      expect([r.stats.active, r.stats.peak, r.stats.started]).toEqual([4, 4, 4])
      await r.list()
      expect([r.stats.peak, r.stats.started]).toEqual([4, 4])
      r.inFlight.shift()!.reject(new Error('transient_timeout'))
      await flush()
      await r.drain()
      expect([r.stats.peak, r.stats.started]).toEqual([4, count])
      expect((await r.list()).find((x) => x.environmentId === 'env-0')?.supported).toBeNull()
      expect([r.stats.started, r.inFlight.length]).toEqual([count + 1, 1])
      await r.drain()
      expect((await r.list()).every((x) => x.supported)).toBe(true)
      expect(r.scan('env-4')).toBe(0)
      r.servers.set('env-0', srv('env-0', 2))
      expect((await r.list()).find((x) => x.environmentId === 'env-0')?.supported).toBeNull()
      await r.drain()
    }
  )

  // Guards STA-32042 (from #76235): four slow servers held back a healthy server's mail.
  it.each([6, 50])(
    'starts a pull and an announcement at once while K=%i background reads are saturated',
    async (count) => {
      const r = makeRig(count)
      await r.list()
      expect([r.stats.active, r.stats.started]).toEqual([4, 4])
      const settled: string[] = []
      const [pulled, announced] = [`env-${count - 1}`, `env-${count - 2}`]
      void r.pull(pulled).then(() => settled.push('pull'))
      void r.announce(announced).then(() => settled.push('announce'))
      await flush()
      expect([r.stats.active, r.stats.started]).toEqual([6, 6])
      expect([r.resolve('env-0'), r.stats.active]).toEqual([true, 5])
      await flush()
      // The waiting reads hold no background slot, so the next background read takes env-0's.
      expect(r.stats.started).toBe(Math.min(count, 7))
      expect([r.resolve(pulled), r.resolve(announced)]).toEqual([true, true])
      await flush()
      expect(settled.sort()).toEqual(['announce', 'pull'])
      await r.drain()
      expect(r.stats.started).toBe(count)
    }
  )

  it.each([5, 50])(
    'admits explicit removal with 0 unrelated waits while K=%i are saturated and clears promote',
    async (count) => {
      const r = makeRig(count)
      await r.list()
      expect([r.stats.active, r.stats.started]).toEqual([4, 4])
      const tail = `env-${count - 1}`
      const pendingTail = Promise.all([r.remove(tail), r.asks(tail)])
      await flush()
      expect([r.resolve(tail), r.stats.started]).toEqual([true, 5])
      expect((await pendingTail)[1]?.serverInstallationId).toBe(`inst-${tail}`)
      expect([r.inFlight.length, r.stats.started, r.scan(tail)]).toEqual([4, 5, 0])
      r.servers.set('env-extra', srv('env-extra'))
      const pendingExtra = r.remove('env-extra')
      await flush()
      expect(r.resolve('env-extra')).toBe(true)
      await pendingExtra
      await r.drain()
      expect(r.stats.started).toBe(count + 1)
    }
  )
})
