// What a paired server pays when desktops relay its rows to phones on Home: server worktree.ps calls per
// desktop per notice across reader kinds, delta bases lost from the shared snapshot LRU, and (on demand,
// ORCA_MEASURE_WORKTREE_PS=1) the handler's CPU per call: plain against snapshot unchanged, one-row delta
// and evicted base.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// A running server answers this from its published host descriptor, in memory; so does the stub.
vi.mock('../hosts/platform-probe/host-descriptor', () => ({
  readCallerStoreInstallationId: async () => 'install-1'
}))

import { WORKTREE_CATALOG_METHODS } from '../rpc/methods/workspaces/worktree-catalog-methods'
import { WorktreePsParams } from '../../../shared/rpc-contract/workspaces/worktree-params'
import type { RuntimeWorktreePsSummary } from '../../../shared/worktree/catalog/runtime-worktree-contracts'
import { relayedServer } from './relayed-row-delta-server.test-fixture'

type Reply = Record<string, unknown>

const worktreePs = WORKTREE_CATALOG_METHODS.find((method) => method.name === 'worktree.ps')!

// Fields as a server's own rows carry them; agents and a linked PR on some, so rows are not trivially small.
function serverRow(index: number, version: number): RuntimeWorktreePsSummary {
  const name = `wt-${String(index).padStart(5, '0')}`
  return {
    workspaceKind: 'git',
    worktreeId: `repo-${index % 12}::/srv/projects/repo-${index % 12}/${name}`,
    repoId: `repo-${index % 12}`,
    hostId: 'local',
    repo: `repo-${index % 12}`,
    path: `/srv/projects/repo-${index % 12}/${name}`,
    branch: `feature/${name}`,
    isArchived: false,
    isMainWorktree: index % 12 === 0,
    hasHostSidebarActivity: index % 7 === 0,
    parentWorktreeId: null,
    childWorktreeIds: [],
    displayName: name,
    workspaceStatus: 'active',
    sortOrder: index,
    lastActivityAt: 1_700_000_000_000 + index,
    linkedIssue: null,
    linkedPR:
      index % 5 === 0
        ? {
            number: 1000 + index,
            state: 'OPEN',
            title: `PR for ${name}`,
            url: `https://x/${index}`
          }
        : null,
    unread: false,
    isPinned: false,
    liveTerminalCount: index % 3,
    hasAttachedPty: index % 3 !== 0,
    // Only row 0 moves between scans: its output and its agent's state.
    preview: `$ build ${name} … step ${index === 0 ? version : 0}`,
    lastOutputAt: 1_700_000_000_000 + (index === 0 ? version * 1000 : 0),
    agents:
      index % 4 === 0
        ? [
            {
              paneKey: `${name}:1`,
              state: index === 0 ? `s${version}` : 'idle',
              agentType: 'claude'
            }
          ]
        : []
  } as unknown as RuntimeWorktreePsSummary
}

function server(count: number) {
  let version = 0
  const runtime = {
    // A fresh scan per call, as the real one builds its rows.
    getWorktreePs: async () => ({
      worktrees: Array.from({ length: count }, (_, index) => serverRow(index, version)),
      totalCount: count,
      truncated: false
    }),
    getRuntimeId: () => 'rt-server'
  }
  const context = { runtime, clientCapabilities: [], clientKind: 'desktop' } as never
  return {
    call: async (params: Record<string, unknown>) =>
      (await worktreePs.handler(
        WorktreePsParams.parse({ limit: 10_000, ...params }),
        context
      )) as Reply,
    // One agent changes state: one row's coarse content moves.
    change: () => {
      version += 1
    }
  }
}

describe('relayed server reads per notice', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it.each([1, 2, 3])(
    'makes one server call per notice per desktop across reader kinds (%i desktops)',
    async (desktops) => {
      const fleet = Array.from({ length: desktops }, () =>
        relayedServer({ rowChanges: true, watched: true })
      )
      // Each desktop: one older phone with row notices, one without (polling), and one snapshot phone.
      for (const desk of fleet) {
        await desk.read(false, 'old-phone')
        await desk.read(false, null)
        await desk.read(true, 'new-phone')
        desk.watch().onChange({ catalog: false })
      }
      vi.advanceTimersByTime(1)
      const before = fleet.map((desk) => desk.sent.length)
      for (let notice = 0; notice < 10; notice += 1) {
        for (const desk of fleet) {
          desk.setState(notice, 'working')
          desk.watch().onRowsChanged?.()
        }
        vi.advanceTimersByTime(1)
        for (const desk of fleet) {
          // Readers in a different order each notice.
          const order: [boolean, string | null][] = [
            [true, 'new-phone'],
            [false, 'old-phone'],
            [false, null]
          ]
          for (const [poll, phone] of notice % 2 ? order.toReversed() : order) {
            await desk.read(poll, phone)
          }
        }
      }
      expect(fleet.map((desk, at) => desk.sent.length - before[at]!)).toEqual(fleet.map(() => 10))
    }
  )
})

describe('shared snapshot LRU in the realistic mix', () => {
  it.each([1, 2, 3])('loses no delta base with %i relaying desktops', async (desktops) => {
    const host = server(1_000)
    // Relaying desktops read on every notice; two directly paired phones, one per notice and one
    // on a 10 s backstop (every fifth 2 s notice).
    const callers = [
      ...Array.from({ length: desktops }, (_, at) => ({ name: `desktop-${at}`, every: 1 })),
      { name: 'phone-live', every: 1 },
      { name: 'phone-backstop', every: 5 }
    ].map((caller) => ({ ...caller, snapshotId: null as string | null, evicted: 0 }))
    for (let round = 0; round < 40; round += 1) {
      host.change()
      for (const caller of callers) {
        if (round % caller.every !== 0) {
          continue
        }
        const reply = await host.call({ afterSnapshotId: caller.snapshotId, acceptRowDelta: true })
        if (caller.snapshotId !== null && 'worktrees' in reply) {
          caller.evicted += 1
        }
        caller.snapshotId = reply.snapshotId as string
      }
    }
    expect(callers.map((caller) => [caller.name, caller.evicted])).toEqual(
      callers.map((caller) => [caller.name, 0])
    )
  })
})

// One-off measurement, not a standing gate: timings depend on the machine and its load.
describe.runIf(process.env.ORCA_MEASURE_WORKTREE_PS === '1')('worktree.ps CPU per call', () => {
  const cpuMs = (run: () => Promise<unknown>) => async () => {
    const start = process.cpuUsage()
    await run()
    const used = process.cpuUsage(start)
    return (used.user + used.system) / 1000
  }
  const median = (values: number[]) => [...values].sort((a, b) => a - b)[values.length >> 1]!
  const p95 = (values: number[]) =>
    [...values].sort((a, b) => a - b)[Math.floor(values.length * 0.95)]!

  it.each([1_000, 7_500])(
    'plain, snapshot unchanged, one-row delta and evicted base at %i rows',
    async (count) => {
      const host = server(count)
      const calls = count > 1_000 ? 60 : 200
      // Serialized as the transport sends it, in every arm.
      const send = async (params: Record<string, unknown>) =>
        JSON.stringify(await host.call(params))
      let base = (await host.call({ afterSnapshotId: null, acceptRowDelta: true }))
        .snapshotId as string
      const arms: Record<string, () => Promise<string>> = {
        plain: () => send({}),
        S0: () => send({ afterSnapshotId: base, acceptRowDelta: true }),
        S1: async () => {
          const text = await send({ afterSnapshotId: base, acceptRowDelta: true })
          base = (JSON.parse(text) as Reply).snapshotId as string
          return text
        },
        Sfull: () => send({ afterSnapshotId: 'evicted', acceptRowDelta: true })
      }
      const results: Record<string, { median: number; p95: number; bytes: number }> = {}
      for (const [arm, run] of Object.entries(arms)) {
        const samples: number[] = []
        let bytes = 0
        for (let at = 0; at < calls + 10; at += 1) {
          if (arm === 'S1') {
            host.change()
          }
          const ms = await cpuMs(async () => {
            bytes = (await run()).length
          })()
          // The first ten warm the JIT and the row-hash memo.
          if (at >= 10) {
            samples.push(ms)
          }
        }
        results[arm] = { median: median(samples), p95: p95(samples), bytes }
      }
      console.log(`worktree.ps at ${count} rows`, JSON.stringify(results))
      expect(results.S0!.median).toBeLessThanOrEqual(results.plain!.median)
      expect(results.S1!.median).toBeLessThanOrEqual(results.plain!.median)
    },
    600_000
  )
})
