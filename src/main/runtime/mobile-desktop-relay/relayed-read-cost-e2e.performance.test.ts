// End-to-end cost of one relayed notice served to one phone: a paired server process (the real runtime
// RPC server: E2EE, framing, reply size limit, the real worktree.ps), this desktop process (its real
// link to the server, relay catalog and phone-facing handler behind its own runtime RPC server), and
// a phone process reading through it. Server and desktop CPU are each process's cpuUsage around the
// notice; phone-facing bytes are the reply the phone receives. One-off measurement, not a standing
// gate: it runs only with ORCA_MEASURE_E2E=1 and writes its results to ORCA_READ_COST_OUT.
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { loadavg, tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { RemoteRuntimeSharedControlConnection } from '../../../shared/remote-runtime/control/remote-runtime-shared-control-connection'
import { parsePairingCode } from '../../../shared/remote-runtime/pairing/pairing'
import { pairedRuntimeConnectionFromOffer } from '../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '../../../shared/remote-runtime/protocol/electron-remote-runtime-client-capabilities'
import { RUNTIME_PROTOCOL_VERSION } from '../../../shared/remote-runtime/protocol/protocol-version'
import { WORKTREE_ROWS_CHANGED_EVENT_RUNTIME_CAPABILITY } from '../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import { MOBILE_RELAY_HOST_WORKTREES_METHOD } from '../../../shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type { RuntimeEnvironmentStatus } from '../../../shared/remote-runtime/host-status/runtime-host-status'
import { MOBILE_RELAY_HOSTS_METHODS } from '../rpc/methods/pairing/mobile-relay-hosts'
import { STATUS_METHODS } from '../rpc/methods/host-management/status'
import { OrcaRuntimeService } from '../orca-runtime'
import { OrcaRuntimeRpcServer } from '../rpc/server/runtime-rpc'
import type {
  MobileDesktopRelayHosts,
  MobileDesktopRelayListing
} from './mobile-desktop-relay-hosts'
import { MobileRelayHostCatalog } from './mobile-relay-host-catalog'
import { OnDemandServerWorktreeRows } from './on-demand-server-worktree-rows'

type Cpu = { user: number; system: number }
type Read = {
  ok: boolean
  error: string | null
  bytes: number
  snapshotId: string | null
  shape: string
  body: string | null
}
type Sample = {
  server: number
  desktop: number
  total: number
  bytes: number
  shape: string
  body: string | null
}

const PEERS = 'src/main/runtime/mobile-desktop-relay/relayed-read-cost-peers.performance.test.ts'
const HOST_ID = 'runtime:env-1'
const MIB4 = 4 * 1024 * 1024

const stops: (() => Promise<unknown>)[] = []
const ROUNDS = Number(process.env.ORCA_READ_COST_ROUNDS ?? 15)
const WSL = process.env.ORCA_READ_COST_WSL === '1'
const MAX_LOAD = 25

const cpuMs = (cpu: Cpu) => (cpu.user + cpu.system) / 1000

function post(port: number, path: string, input: unknown = {}): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path, method: 'POST' }, (res) => {
      let text = ''
      res.on('data', (chunk) => (text += String(chunk)))
      res.on('end', () => resolve(JSON.parse(text || '{}') as Record<string, unknown>))
    })
    req.on('error', reject)
    req.end(JSON.stringify(input))
  })
}

async function startPeer(
  role: 'host' | 'phone',
  env: Record<string, string>,
  peers: ChildProcess[]
): Promise<{ port: number } & Record<string, unknown>> {
  const file = join(mkdtempSync(join(tmpdir(), 'orca-read-cost-')), 'control.json')
  const child = spawn(
    'npx',
    ['vitest', 'run', '-c', 'config/vitest.performance.config.ts', '--maxWorkers=1', PEERS],
    {
      env: { ...process.env, ...env, ORCA_READ_COST_ROLE: role, ORCA_READ_COST_FILE: file },
      stdio: 'ignore'
    }
  )
  peers.push(child)
  child.on('exit', () => undefined)
  for (let waited = 0; waited < 120_000; waited += 250) {
    if (existsSync(file)) {
      const started = JSON.parse(readFileSync(file, 'utf8')) as { port: number }
      stops.push(() => post(started.port, '/stop').catch(() => ({})))
      return started
    }
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error(`${role} peer did not start`)
}

const quantile = (values: number[], q: number) => {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(q * (sorted.length - 1) + 0.5))]!
}
const summary = (values: number[]) => ({
  median: +quantile(values, 0.5).toFixed(2),
  p25: +quantile(values, 0.25).toFixed(2),
  p75: +quantile(values, 0.75).toFixed(2),
  min: +Math.min(...values).toFixed(2),
  max: +Math.max(...values).toFixed(2)
})

function shuffled<T>(items: readonly T[]): T[] {
  const out = [...items]
  for (let at = out.length - 1; at > 0; at -= 1) {
    const pick = Math.floor(Math.random() * (at + 1))
    ;[out[at], out[pick]] = [out[pick]!, out[at]!]
  }
  return out
}

describe.runIf(process.env.ORCA_MEASURE_E2E === '1')('relayed read cost end to end', () => {
  it('measures plain, S0, S1 and Sfull through the real channel', async () => {
    const peers: ChildProcess[] = []
    const scratch = mkdtempSync(join(tmpdir(), 'orca-read-cost-desktop-'))
    const results: Record<string, unknown> = {
      load: [] as number[][],
      serverErrors: [] as string[]
    }
    const roundLoads: (string | number)[][] = []
    results.roundLoads = roundLoads
    const lowLoad = async (): Promise<number> => {
      for (let wait = 0; wait < 360 && loadavg()[0]! > MAX_LOAD; wait += 1) {
        await new Promise((resolve) => setTimeout(resolve, 5_000))
      }
      return +loadavg()[0]!.toFixed(2)
    }
    const loadNow = () => (results.load as number[][]).push(loadavg().map((v) => +v.toFixed(2)))
    try {
      loadNow()
      const host = await startPeer('host', { ORCA_READ_COST_USER_DATA: scratch }, peers)
      const link = new RemoteRuntimeSharedControlConnection(
        pairedRuntimeConnectionFromOffer(parsePairingCode(String(host.pairingUrl))!),
        { clientCapabilities: [...ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES] }
      )
      const listing: MobileDesktopRelayListing = {
        environments: [
          {
            id: 'env-1',
            name: 'Build box',
            pairingRevision: 1,
            runtimeId: String(host.runtimeId),
            // This desktop's own WSL host takes the same relayed rows path as any paired server.
            ...(WSL ? { wslDistro: 'Ubuntu' } : {})
          }
        ],
        statusByEnvironmentId: new Map([
          [
            'env-1',
            {
              status: {
                capabilities: [WORKTREE_ROWS_CHANGED_EVENT_RUNTIME_CAPABILITY],
                runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
                minCompatibleRuntimeClientVersion: RUNTIME_PROTOCOL_VERSION
              },
              checkedAt: 1
            } as unknown as RuntimeEnvironmentStatus
          ]
        ]),
        sshTargetLabels: new Map(),
        sshConnectionStates: new Map()
      } as unknown as MobileDesktopRelayListing
      const hosts = {
        list: async () => listing,
        call: (_host: unknown, method: string, params: unknown, options?: { timeoutMs?: number }) =>
          link.request(method, params, options?.timeoutMs ?? 30_000).then(
            (response) => {
              if (!response.ok) {
                ;(results.serverErrors as string[]).push(`${method}: ${response.error.message}`)
              }
              return response
            },
            (error: unknown) => {
              ;(results.serverErrors as string[]).push(`${method} threw: ${String(error)}`)
              throw error
            }
          ),
        watchChanges: () => ({ close: () => {}, current: () => true }),
        onStatusChanged: () => () => {}
      } as unknown as MobileDesktopRelayHosts
      const newCatalog = () =>
        new MobileRelayHostCatalog({
          hosts,
          serverRows: new OnDemandServerWorktreeRows(hosts),
          hostLabelOverrides: () => new Map(),
          getWorkspaceSession: () => null
        })
      let catalog = newCatalog()
      const relay = MOBILE_RELAY_HOSTS_METHODS.find(
        (method) => method.name === MOBILE_RELAY_HOST_WORKTREES_METHOD
      )!
      const desktop = new OrcaRuntimeRpcServer({
        runtime: new OrcaRuntimeService(),
        userDataPath: mkdtempSync(join(scratch, 'desktop-')),
        enableWebSocket: true,
        wsPort: 0,
        methods: [
          ...STATUS_METHODS,
          {
            ...relay,
            handler: (params: never, ctx: never) =>
              relay.handler(params, { ...(ctx as object), mobileRelayHosts: catalog } as never)
          } as typeof relay
        ]
      })
      await desktop.start()
      const offer = desktop.createPairingOffer({
        address: '127.0.0.1',
        scope: 'runtime',
        name: 'Desk'
      })
      if (!offer.available) {
        throw new Error('desktop pairing unavailable')
      }
      const phone = await startPeer('phone', { ORCA_READ_COST_PAIRING: offer.pairingUrl }, peers)

      let phoneBase: string | null = null
      const read = async (snapshot: boolean): Promise<Read> => {
        const reply = (await post(
          phone.port,
          '/read',
          snapshot
            ? { hostId: HOST_ID, afterSnapshotId: phoneBase, acceptRowDelta: true }
            : { hostId: HOST_ID }
        )) as Read
        if (snapshot && reply.snapshotId) {
          phoneBase = reply.snapshotId
        }
        return reply
      }
      const notice = async (snapshot: boolean): Promise<Sample> => {
        const before = (await post(host.port, '/cpu')).cpu as Cpu
        const start = process.cpuUsage()
        const reply = await read(snapshot)
        const desktopMs = cpuMs(process.cpuUsage(start))
        const after = (await post(host.port, '/cpu')).cpu as Cpu
        const serverMs = cpuMs(after) - cpuMs(before)
        return {
          server: serverMs,
          desktop: desktopMs,
          total: serverMs + desktopMs,
          bytes: reply.bytes,
          shape: reply.ok ? reply.shape : `error:${reply.error}`,
          body: reply.body
        }
      }
      const arms: Record<string, () => Promise<Sample>> = {
        plain: () => notice(false),
        S0: async () => {
          await read(true)
          return notice(true)
        },
        S1: async () => {
          await read(true)
          await post(host.port, '/change')
          return notice(true)
        },
        Sfull: async () => {
          await read(true)
          // The desktop's delta base is gone, as when the server's LRU dropped it.
          catalog = newCatalog()
          return notice(true)
        }
      }
      const measure = async (label: string, count: number, realShape: boolean, rounds = ROUNDS) => {
        const { replyBytes, replyTokens } = await post(host.port, '/rows', {
          count,
          agentBytes: 0,
          realShape
        })
        catalog = newCatalog()
        phoneBase = null
        const samples: Record<string, Sample[]> = { plain: [], S0: [], S1: [], Sfull: [] }
        for (let round = 0; round < rounds + 3; round += 1) {
          // Every measured round starts at a 1-minute load of 25 or less, on this shared machine.
          roundLoads.push([label, round, await lowLoad()])
          for (const arm of shuffled(Object.keys(arms))) {
            const sample = await arms[arm]!()
            // The first three rounds warm the JIT and every memo.
            if (round >= 3) {
              samples[arm]!.push(sample)
            }
          }
          roundLoads.at(-1)!.push(+loadavg()[0]!.toFixed(2))
        }
        loadNow()
        results[label] = Object.fromEntries([
          ['serverReplyBytes', replyBytes],
          ['serverReplyTokens', replyTokens],
          ...Object.entries(samples).map(([arm, list]) => [
            arm,
            {
              server: summary(list.map((s) => s.server)),
              desktop: summary(list.map((s) => s.desktop)),
              total: summary(list.map((s) => s.total)),
              phoneBytes: list[0]!.bytes,
              shapes: [...new Set(list.map((s) => s.shape))]
            }
          ])
        ])
      }

      // Harness rows: 1,000, then the most a plain read still relays whole.
      await measure('harness-1000', 1_000, false)
      const perRow =
        Number((results['harness-1000'] as { serverReplyBytes: number }).serverReplyBytes) / 1_000
      let fitting = Math.floor(MIB4 / perRow / 100) * 100
      // Step down until a plain read carries every row: the reader's JSON structure limit can bind first.
      for (;;) {
        await post(host.port, '/rows', { count: fitting, agentBytes: 0, realShape: false })
        catalog = newCatalog()
        if ((await read(false)).shape === 'full') {
          break
        }
        fitting -= 100
      }
      results.fittingRows = fitting
      await measure(`harness-${fitting}`, fitting, false)
      // Real-shape rows: the measured median's size and structure.
      await measure('real-1000', 1_000, true)

      // Over the limits, the first read, plain and snapshot (no base exists): past the server's
      // single-reply bytes, and inside them but past the reader's JSON structure limit.
      const overLimit = async (label: string, count: number) => {
        const { replyBytes, replyTokens } = await post(host.port, '/rows', {
          count,
          agentBytes: 0,
          realShape: false
        })
        const errorsBefore = (results.serverErrors as string[]).length
        const over: Record<string, Sample[]> = { plain: [], snapshotFirst: [] }
        for (let round = 0; round < 5; round += 1) {
          roundLoads.push([label, round, await lowLoad()])
          for (const arm of shuffled(Object.keys(over))) {
            catalog = newCatalog()
            phoneBase = null
            over[arm]!.push(await notice(arm === 'snapshotFirst'))
          }
        }
        results[label] = {
          serverReplyBytes: replyBytes,
          serverReplyTokens: replyTokens,
          serverErrors: [...new Set((results.serverErrors as string[]).slice(errorsBefore))],
          ...Object.fromEntries(
            Object.entries(over).map(([arm, list]) => [
              arm,
              {
                server: summary(list.map((s) => s.server)),
                desktop: summary(list.map((s) => s.desktop)),
                phoneBytes: list[0]!.bytes,
                phoneBody: list[0]!.body,
                shapes: [...new Set(list.map((s) => s.shape))]
              }
            ])
          )
        }
      }
      await overLimit('over-7500', 7_500)
      await overLimit('over-structure-5500', 5_500)
      loadNow()
      link.close()
      await desktop.stop()
    } finally {
      await Promise.all(stops.splice(0).map((stop) => stop()))
      for (const child of peers) {
        child.kill()
      }
      rmSync(scratch, { recursive: true, force: true })
      writeFileSync(
        process.env.ORCA_READ_COST_OUT ?? join(tmpdir(), 'orca-read-cost.json'),
        JSON.stringify(results, null, 2)
      )
    }
    expect(results.fittingRows).toBeGreaterThan(1_000)
    for (const label of ['harness-1000', `harness-${String(results.fittingRows)}`, 'real-1000']) {
      expect((results[label] as Record<string, { shapes: string[] }>).plain.shapes).toEqual([
        'full'
      ])
    }
  }, 7_000_000)
})
