import { describe, expect, it, vi } from 'vitest'
import type { MobileDesktopRelayHosts } from '../runtime/mobile-desktop-relay/mobile-desktop-relay-hosts'
import { parseServerWorktreeRows, TrayAgentPanelRemoteRows } from './tray-agent-panel-remote-rows'

// The listing is the described servers themselves, so the test controls which are available.
vi.mock('../runtime/mobile-desktop-relay/mobile-relay-host-descriptions', () => ({
  describeRelayHostListing: (listing: { servers: unknown[] }) => listing.servers
}))

const LEAF = '0b6c3f2e-4d1a-4c7b-9e2f-1a2b3c4d5e6f'

function agent(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    paneKey: `tab-1:${LEAF}`,
    parentPaneKey: null,
    state: 'working',
    updatedAt: 1_000,
    stateStartedAt: 900,
    toolName: 'Edit',
    toolInput: 'src/a.ts',
    interrupted: false,
    displayName: null,
    taskTitle: null,
    prompt: 'fix it',
    agentType: 'claude',
    ...overrides
  }
}

function worktree(agents: unknown[], overrides: Record<string, unknown> = {}): unknown {
  return {
    worktreeId: 'repo-1::/srv/repo',
    repoId: 'repo-1',
    hostId: 'local',
    repo: 'repo',
    branch: 'main',
    isArchived: false,
    displayName: 'repo',
    agents,
    ...overrides
  }
}

describe('parseServerWorktreeRows', () => {
  it('keeps only rows it can read, under the server host id, with local receipt clocks and mirrored keys', () => {
    const receipts = new Map()
    const [row, ...rest] = parseServerWorktreeRows(
      'env-1',
      [
        worktree([agent(), agent({ state: 'sleeping' }), { paneKey: 42 }]),
        worktree([], { worktreeId: 7 })
      ],
      receipts,
      50_000
    )
    expect(rest).toEqual([])
    expect(row.hostId).toBe('runtime:env-1')
    expect(row.agents).toHaveLength(1)
    const [parsed] = row.agents
    // Freshness must run from this desktop's receipt, never the server's clock.
    expect(parsed.mirroredEvidenceReceivedAt).toBe(50_000)
    // Reads of a server terminal are kept under the key this desktop mirrors it as.
    expect(parsed.localPaneKey).toBe(`web-terminal-tab-1:${LEAF}`)

    // The same evidence seen again keeps its first receipt, so a quiet pane still ages.
    const [again] = parseServerWorktreeRows('env-1', [worktree([agent()])], receipts, 90_000)
    expect(again.agents[0].mirroredEvidenceReceivedAt).toBe(50_000)

    // A receipt keeps only its clocks, and goes once the server stops listing its pane.
    expect(receipts.get(`tab-1:${LEAF}`)).toEqual({
      updatedAt: 1_000,
      mirroredEvidenceReceivedAt: 50_000
    })
    parseServerWorktreeRows('env-1', [worktree([])], receipts, 95_000)
    expect(receipts.size).toBe(0)
  })
})

describe('TrayAgentPanelRemoteRows', () => {
  it('drops a reply that lands after its server became unavailable, even when following it failed', async () => {
    const server = {
      hostId: 'runtime:env-1',
      environmentId: 'env-1',
      identity: { pairingRevision: 1, runtimeId: 'r1' },
      label: 'dev-box',
      health: 'available'
    }
    const listing = { servers: [server] }
    let reply: (value: unknown) => void = () => {}
    let onStatus: () => void = () => {}
    const hosts = {
      list: () => listing,
      onStatusChanged: (listener: () => void) => {
        onStatus = listener
        return () => {}
      },
      watchChanges: () => Promise.reject(new Error('no relayable environment')),
      call: () => new Promise((resolve) => (reply = resolve))
    }
    const remote = new TrayAgentPanelRemoteRows(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake implements every hosts member the rows call.
      () => hosts as unknown as MobileDesktopRelayHosts
    )
    const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))
    vi.spyOn(console, 'warn').mockImplementation(() => {})

    remote.start(() => {})
    await settle()
    listing.servers = []
    onStatus()
    await settle()
    reply({ ok: true, result: { worktrees: [worktree([agent()])] } })
    await settle()

    expect(remote.rows()).toEqual([])
    remote.stop()
  })

  it('keeps a server listed by a newer listing when an older one lands after it', async () => {
    const server = {
      hostId: 'runtime:env-1',
      environmentId: 'env-1',
      identity: { pairingRevision: 1, runtimeId: 'r1' },
      label: 'dev-box',
      health: 'available'
    }
    const listings: ((value: { servers: unknown[] }) => void)[] = []
    let onStatus: () => void = () => {}
    const watch = { close: vi.fn(), current: () => true }
    const hosts = {
      list: () => new Promise((resolve) => listings.push(resolve)),
      onStatusChanged: (listener: () => void) => {
        onStatus = listener
        return () => {}
      },
      watchChanges: () => Promise.resolve(watch),
      call: () => Promise.resolve({ ok: true, result: { worktrees: [worktree([agent()])] } })
    }
    const remote = new TrayAgentPanelRemoteRows(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake implements every hosts member the rows call.
      () => hosts as unknown as MobileDesktopRelayHosts
    )
    const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

    remote.start(() => {})
    onStatus()
    listings[1]({ servers: [server] })
    await settle()
    listings[0]({ servers: [] })
    await settle()

    expect(remote.rows()).toHaveLength(1)
    expect(watch.close).not.toHaveBeenCalled()
    remote.stop()
  })

  it.each(['resolves', 'rejects'] as const)(
    'stays empty when following %s after its server became unavailable',
    async (outcome) => {
      const listing = {
        servers: [
          {
            hostId: 'runtime:env-1',
            environmentId: 'env-1',
            identity: { pairingRevision: 1, runtimeId: 'r1' },
            label: 'dev-box',
            health: 'available'
          }
        ]
      }
      const watch = { close: vi.fn(), current: () => true }
      let opened: (value: unknown) => void = () => {}
      let failed: (error: Error) => void = () => {}
      let onStatus: () => void = () => {}
      const call = vi.fn(() =>
        Promise.resolve({ ok: true, result: { worktrees: [worktree([agent()])] } })
      )
      const hosts = {
        list: () => listing,
        onStatusChanged: (listener: () => void) => {
          onStatus = listener
          return () => {}
        },
        watchChanges: () =>
          new Promise((resolve, reject) => {
            opened = resolve
            failed = reject
          }),
        call
      }
      const remote = new TrayAgentPanelRemoteRows(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake implements every hosts member the rows call.
        () => hosts as unknown as MobileDesktopRelayHosts
      )
      const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))
      vi.spyOn(console, 'warn').mockImplementation(() => {})

      remote.start(() => {})
      await settle()
      listing.servers = []
      onStatus()
      await settle()
      if (outcome === 'resolves') {
        opened(watch)
      } else {
        failed(new Error('relay went away'))
      }
      await settle()

      expect(call).not.toHaveBeenCalled()
      expect(remote.rows()).toEqual([])
      if (outcome === 'resolves') {
        expect(watch.close).toHaveBeenCalled()
      }
      remote.stop()
    }
  )
})
