// Guards bounded background support probes (<=4) and immediate foreground promotion/admission.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ORCHESTRATION_CLIENT_AGENT_ASKS_RUNTIME_CAPABILITY } from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { PairedServerServersResult } from '../../../../../shared/rpc-contract/paired-server-asks-params'
import { publishHostDescriptor } from '../../../hosts/platform-probe/host-descriptor'
import { PAIRED_SERVER_ASKS_METHODS } from '../../../rpc/methods/paired-server-asks/paired-server-asks-methods'
import type { RpcContext } from '../../../rpc/core'
import type { OrchestrationWorkerServer } from '../environment-transport'
import { pairedServerAsksFor } from './paired-server-asks-pull'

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
  const runtime = {
    getRuntimeId: () => 'rt-local',
    readMachineName: () => 'Local Mac',
    getOrchestrationDb: () => ({ db: { prepare: () => ({ get: () => undefined }) } }),
    listOrchestrationWorkerServers: async () =>
      [...servers.values()].map(({ environmentId, name }) => ({ environmentId, name })),
    resolveOrchestrationWorkerServer: async (id: string) => servers.get(id)!,
    callOrchestrationWorkerServer: (id: string) => {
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
  const fg = (id: string) => pairedServerAsksFor(runtime, ctx.runtime.getOrchestrationDb(), id)
  const drainWaves = async () => {
    while (inFlight.length > 0) {
      const wave = inFlight.splice(0)
      expect(wave.length).toBeLessThanOrEqual(4)
      wave.forEach((p) => p.resolve(okStatus(p.id)))
      await flush()
    }
  }
  const resolveId = (id: string) => {
    const i = inFlight.findIndex((p) => p.id === id)
    if (i !== -1) {
      inFlight.splice(i, 1)[0]!.resolve(okStatus(id))
    }
    return i !== -1
  }
  return { servers, inFlight, stats, list, fg, drainWaves, resolveId }
}

describe('paired-server-asks support probe concurrency perf contracts', () => {
  beforeAll(() => publishHostDescriptor('rt-local', { installationId: 'inst-local' }))
  afterAll(() => publishHostDescriptor('rt-local', null))

  it.each([5, 50])(
    'caps background probes at 4, joins duplicates, covers K=%i pairings, and recovers failures',
    async (count) => {
      const { servers, inFlight, stats, list, drainWaves } = makeRig(count)
      const first = await list()
      expect([first.length, first.every((r) => r.supported === null)]).toEqual([count, true])
      expect([stats.active, stats.peak, stats.started]).toEqual([4, 4, 4])
      await list()
      expect([stats.peak, stats.started]).toEqual([4, 4])
      const failed = inFlight.shift()!
      failed.reject(new Error('transient_timeout'))
      await flush()
      await drainWaves()
      expect([stats.peak, stats.started]).toEqual([4, count])
      expect((await list()).find((r) => r.environmentId === failed.id)?.supported).toBeNull()
      expect([stats.started, inFlight.length]).toEqual([count + 1, 1])
      await drainWaves()
      expect((await list()).every((r) => r.supported === true)).toBe(true)
      expect(stats.started).toBe(count + 1)
      servers.set('env-0', srv('env-0', 2))
      expect((await list()).find((r) => r.environmentId === 'env-0')?.supported).toBeNull()
      expect(stats.started).toBe(count + 2)
      await drainWaves()
      expect((await list()).every((r) => r.supported === true)).toBe(true)
    }
  )

  it.each([5, 50])(
    'starts foreground pairedServerAsksFor with 0 unrelated waits while K=%i probes are saturated',
    async (count) => {
      const { servers, inFlight, stats, list, fg, drainWaves, resolveId } = makeRig(count)
      await list()
      expect([stats.active, stats.started]).toEqual([4, 4])
      const tail = `env-${count - 1}`
      const pendingTail = Promise.all([fg(tail), fg(tail)])
      await flush()
      expect([resolveId(tail), stats.started]).toEqual([true, 5])
      expect((await pendingTail).map((r) => r?.serverInstallationId)).toEqual([
        `inst-${tail}`,
        `inst-${tail}`
      ])
      expect([inFlight.length, stats.started]).toEqual([4, 5])
      servers.set('env-extra', srv('env-extra'))
      const pendingExtra = fg('env-extra')
      await flush()
      expect(resolveId('env-extra')).toBe(true)
      expect((await pendingExtra)?.serverInstallationId).toBe('inst-env-extra')
      await drainWaves()
      expect(stats.started).toBe(count + 1)
    }
  )
})
