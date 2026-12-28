// What a paired server pays when desktops relay its rows to phones on Home: server worktree.ps calls per
// desktop per notice across reader kinds, and delta bases lost from the shared snapshot LRU. Guards the
// relayed server rows on Home (#63211).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// A running server answers this from its published host descriptor, in memory; so does the stub.
vi.mock('../hosts/platform-probe/host-descriptor', () => ({
  readCallerStoreInstallationId: async () => 'install-1'
}))

import { WORKTREE_CATALOG_METHODS } from '../rpc/methods/workspaces/worktree-catalog-methods'
import { WorktreePsParams } from '#shared/rpc-contract/workspaces/worktree-params'
import type { RpcContext } from '../rpc/core'
import type { RuntimeWorktreePsSummary } from '#shared/worktree/catalog/runtime-worktree-contracts'
import { relayedServer } from './relayed-row-delta-server.test-fixture'

const worktreePs = WORKTREE_CATALOG_METHODS.find((method) => method.name === 'worktree.ps')!

// Fields as a server's own rows carry them; agents and a linked PR on some, so rows are not trivially small.
function serverRow(index: number, version: number): RuntimeWorktreePsSummary {
  const name = `wt-${String(index).padStart(5, '0')}`
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worktree.ps passes agent rows through unread.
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
    parts: {
      host: {
        getRuntimeId: () => 'rt-server'
      },

      overview: {
        getWorktreePs: async () => ({
          worktrees: Array.from({ length: count }, (_, index) => serverRow(index, version)),
          totalCount: count,
          truncated: false
        })
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worktree.ps reads only these.
  const context = {
    runtime,
    clientCapabilities: [],
    clientKind: 'desktop'
  } as unknown as RpcContext
  return {
    call: async (params: Record<string, unknown>): Promise<object> => {
      const reply = await worktreePs.handler(
        WorktreePsParams.parse({ limit: 10_000, ...params }),
        context
      )
      if (typeof reply !== 'object' || reply === null) {
        throw new Error('worktree.ps returned no reply object')
      }
      return reply
    },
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
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })
  it.each([1, 2, 3])('loses no delta base with %i relaying desktops', async (desktops) => {
    const host = server(1_000)
    // Relaying desktops read on every notice; two directly paired phones, one per notice and one
    // on a 10 s backstop (every fifth 2 s notice).
    const callers = [
      ...Array.from({ length: desktops }, (_, at) => ({ name: `desktop-${at}`, every: 1 })),
      { name: 'phone-live', every: 1 },
      { name: 'phone-backstop', every: 5 }
    ].map(
      (caller): { name: string; every: number; snapshotId: string | null; evicted: number } => ({
        ...caller,
        snapshotId: null,
        evicted: 0
      })
    )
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
        caller.snapshotId =
          'snapshotId' in reply && typeof reply.snapshotId === 'string' ? reply.snapshotId : null
      }
    }
    expect(callers.map((caller) => [caller.name, caller.evicted])).toEqual(
      callers.map((caller) => [caller.name, 0])
    )
  })
})
