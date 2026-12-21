// Guards bounded support probe admission (<=4 concurrent) across cold paired servers while
// preserving duplicate joins, pairing revision invalidation, eventual coverage, and retry.
import { describe, expect, it } from 'vitest'
import { ORCHESTRATION_CLIENT_AGENT_ASKS_RUNTIME_CAPABILITY } from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { PairedServerServersResult } from '../../../../../shared/rpc-contract/paired-server-asks-params'
import { PAIRED_SERVER_ASKS_METHODS } from '../../../rpc/methods/paired-server-asks/paired-server-asks-methods'
import type { RpcContext } from '../../../rpc/core'
import type { OrchestrationWorkerServer } from '../environment-transport'

type Deferred = {
  environmentId: string
  resolve: (v: unknown) => void
  reject: (e: unknown) => void
}

const serversMethod = PAIRED_SERVER_ASKS_METHODS.find((m) => m.name === 'pairedServerAsks.servers')!
const okStatus = (id: string) => ({
  hostPlatform: 'linux',
  capabilities: [ORCHESTRATION_CLIENT_AGENT_ASKS_RUNTIME_CAPABILITY],
  hostDescriptor: { installationId: `inst-${id}` }
})
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0))
const readServers = async (ctx: RpcContext) =>
  PairedServerServersResult.parse(await serversMethod.handler({}, ctx))

describe('paired-server-asks support probe concurrency perf contracts', () => {
  it.each([5, 50])(
    'caps concurrent probes at 4, joins duplicates, covers all K=%i pairings, and recovers failures',
    async (count) => {
      const servers = new Map<string, OrchestrationWorkerServer>(
        Array.from({ length: count }, (_, i) => [
          `env-${i}`,
          {
            environmentId: `env-${i}`,
            name: `Server ${i}`,
            peerFingerprint: `key-${i}`,
            pairingRevision: 1
          }
        ])
      )
      const inFlight: Deferred[] = []
      let active = 0
      let peak = 0
      let started = 0
      const stub = {
        runtime: {
          getRuntimeId: () => 'rt-local',
          readMachineName: () => 'Local Mac',
          getOrchestrationDb: () => ({ db: { prepare: () => ({ get: () => undefined }) } }),
          listOrchestrationWorkerServers: async () =>
            [...servers.values()].map(({ environmentId, name }) => ({ environmentId, name })),
          resolveOrchestrationWorkerServer: async (id: string) => servers.get(id)!,
          callOrchestrationWorkerServer: (environmentId: string) => {
            started += 1
            peak = Math.max(peak, ++active)
            return new Promise((resolve, reject) => {
              inFlight.push({
                environmentId,
                resolve: (v) => {
                  active -= 1
                  resolve(v)
                },
                reject: (e) => {
                  active -= 1
                  reject(e)
                }
              })
            })
          }
        }
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only the runtime methods pairedServerAsks.servers invokes
      const ctx = stub as unknown as RpcContext

      const first = await readServers(ctx)
      expect(first.servers).toHaveLength(count)
      expect(first.servers.every((r) => r.supported === null)).toBe(true)
      expect([active, peak, started]).toEqual([4, 4, 4])

      // Duplicate request joins pending/queued reads with zero extra probe starts.
      await readServers(ctx)
      expect([peak, started]).toEqual([4, 4])

      // Fail first probe and drain all remaining waves; peak stays <= 4 and all K-1 settle.
      const failed = inFlight.shift()!
      failed.reject(new Error('transient_timeout'))
      await flush()
      while (inFlight.length > 0) {
        const wave = inFlight.splice(0)
        expect(wave.length).toBeLessThanOrEqual(4)
        for (const p of wave) {
          p.resolve(okStatus(p.environmentId))
        }
        await flush()
      }
      expect([peak, started]).toEqual([4, count])

      // Failure recovery retries only the failed pairing; settled pairings stay cached.
      const retry = await readServers(ctx)
      expect(retry.servers.find((r) => r.environmentId === failed.environmentId)?.supported).toBe(
        null
      )
      expect([started, inFlight.length]).toEqual([count + 1, 1])
      inFlight.shift()!.resolve(okStatus(failed.environmentId))
      await flush()
      const settled = await readServers(ctx)
      expect(settled.servers.every((r) => r.supported === true)).toBe(true)
      expect(started).toBe(count + 1)

      // Pairing revision change invalidates only the re-paired server.
      servers.set('env-0', { ...servers.get('env-0')!, pairingRevision: 2 })
      const repaired = await readServers(ctx)
      expect(repaired.servers.find((r) => r.environmentId === 'env-0')?.supported).toBeNull()
      expect(started).toBe(count + 2)
      inFlight.shift()!.resolve(okStatus('env-0'))
      await flush()
      expect((await readServers(ctx)).servers.every((r) => r.supported === true)).toBe(true)
    }
  )
})
