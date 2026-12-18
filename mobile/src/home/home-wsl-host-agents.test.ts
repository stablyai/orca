import { afterEach, describe, expect, it } from 'vitest'
import type { MobileRelayHost } from '../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type { RuntimeWorktreeAgentRow } from '../../../src/shared/worktree/catalog/runtime-worktree-contracts'
import {
  homeAgentEntries,
  homeWorktreeInfo,
  type HostWorktreeInfo
} from '../worktree/catalog/home-worktree-info'
import type { Worktree } from '../worktree/workspace-list/workspace-list-types'
import type { ConnectionState } from '../transport/connection/connection-state'
import { hostAgents, selectActiveAgents } from '../agents/agent-list-rows'
import {
  recordHostInstallation,
  resetDirectPairingInstallationsForTests
} from '../host-descriptors/direct-pairing-installations'
import { HOME_ROWS_TOO_LARGE, pickHomeWslHosts, withWslHostAgents } from './home-wsl-host-agents'
import { agentsByHome, homeAgentsKey } from './bots/home-bot-row-views'

afterEach(() => {
  resetDirectPairingInstallationsForTests()
})

const wsl: MobileRelayHost = {
  hostId: 'runtime:wsl',
  label: 'Ubuntu',
  health: 'available',
  relay: 'ready',
  rowChanges: true,
  installationId: 'install-wsl',
  wsl: { distro: 'Ubuntu' }
}
const paired: MobileRelayHost = {
  hostId: 'runtime:mac',
  label: 'Build Mac',
  health: 'available',
  relay: 'ready',
  rowChanges: true,
  installationId: 'install-mac'
}
const agent: RuntimeWorktreeAgentRow = {
  paneKey: 'pane-1',
  parentPaneKey: null,
  state: 'working',
  agentType: 'claude',
  prompt: 'p',
  taskTitle: null,
  displayName: null,
  lastAssistantMessage: null,
  toolName: null,
  toolInput: null,
  interrupted: false,
  stateStartedAt: 1,
  updatedAt: 1,
  activity: {
    listed: true,
    status: 'working',
    unread: true,
    clearable: true,
    sortAt: 1,
    title: 'p'
  }
}
const row = (hostId: string, worktreeId: string) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields Home's projection reads.
  ({
    hostId,
    worktreeId,
    repoId: 'r',
    displayName: worktreeId,
    repo: 'r',
    branch: 'b',
    agents: [agent]
  }) as unknown as Worktree
const desktop = (agents: HostWorktreeInfo['agents']): HostWorktreeInfo => ({
  hostId: 'desk',
  totalWorktrees: 1,
  activeCount: 1,
  agents
})

describe('Home WSL host agents', () => {
  // Copies of one store (a cloned machine image) share an installation id; only the running process tells them apart.
  it('lists copies of one store apart when both name a different running process', () => {
    const copy: MobileRelayHost = { ...paired, runtimeId: 'rt-1' }
    const twin: MobileRelayHost = {
      ...paired,
      hostId: 'runtime:mac-clone',
      label: 'Clone Mac',
      runtimeId: 'rt-2'
    }
    expect(pickHomeWslHosts(['desk-a', 'desk-b'], { 'desk-a': [copy], 'desk-b': [twin] })).toEqual([
      { desktopHostId: 'desk-a', host: copy },
      { desktopHostId: 'desk-b', host: twin }
    ])
    // A desktop that names no process can't tell copies apart, so they list as one, as before.
    const older = { ...twin, runtimeId: undefined }
    expect(pickHomeWslHosts(['desk-a', 'desk-b'], { 'desk-a': [copy], 'desk-b': [older] })).toEqual(
      [{ desktopHostId: 'desk-a', host: copy }]
    )
  })

  it('keeps two copies one desktop relays apart, down to their bot homes’ agents', () => {
    const copy: MobileRelayHost = { ...paired, runtimeId: 'rt-1' }
    const twin: MobileRelayHost = { ...copy, hostId: 'runtime:mac-clone', runtimeId: 'rt-2' }
    const picks = pickHomeWslHosts(['desk'], { desk: [copy, twin] })
    expect(picks.map((pick) => pick.host.hostId)).toEqual(['runtime:mac', 'runtime:mac-clone'])
    const info = withWslHostAgents({ desk: desktop([]) }, picks, [
      [row('runtime:mac', 'home')],
      [row('runtime:mac-clone', 'home')]
    ])
    const homes = agentsByHome(info.desk)
    expect(homes.get(homeAgentsKey('runtime:mac', 'home'))).toHaveLength(1)
    expect(homes.get(homeAgentsKey('runtime:mac-clone', 'home'))).toHaveLength(1)
  })

  // Three desktops relay copies of one store, one of them an older desktop that names no process.
  it('never lists one running process twice, in any desktop order', () => {
    const copy = (desk: string, runtimeId?: string, wsl?: true): [string, MobileRelayHost] => [
      desk,
      {
        ...paired,
        hostId: `runtime:${desk}-mac`,
        ...(runtimeId ? { runtimeId } : {}),
        ...(wsl ? { wsl: { distro: 'Ubuntu' } } : {})
      }
    ]
    const orders = <T>(items: T[]): T[][] =>
      items.length <= 1
        ? [items]
        : items.flatMap((item, at) =>
            orders(items.filter((_, other) => other !== at)).map((rest) => [item, ...rest])
          )
    const listed = (hosts: [string, MobileRelayHost][]): (string | undefined)[][] =>
      orders(hosts).map((order) =>
        pickHomeWslHosts(
          order.map(([desk]) => desk),
          Object.fromEntries(order.map(([desk, host]) => [desk, [host]]))
        ).map((pick) => pick.host.runtimeId)
      )
    // One process (rt-1) seen through three desktops: once, whichever desktop comes first.
    for (const picked of listed([copy('a', 'rt-1'), copy('b'), copy('c', 'rt-1')])) {
      expect(picked).toHaveLength(1)
    }
    // Two copies (rt-1, rt-2) and a desktop naming neither: its host is either copy, so it is
    // listed only alone, and is never the one a WSL host matching both copies replaces.
    for (const old of [copy('b'), copy('b', undefined, true)]) {
      for (const picked of listed([copy('a', 'rt-1'), old, copy('c', 'rt-2')])) {
        expect(picked.length === 1 || !picked.includes(undefined)).toBe(true)
        expect(new Set(picked).size).toBe(picked.length)
      }
    }
    // A host skipped as a copy already listed leaves no mark: the other copy after it still lists.
    expect(listed([copy('a', 'rt-1'), copy('b'), copy('c', 'rt-2')])[0]).toEqual(['rt-1', 'rt-2'])
  })

  it('reads a WSL host two desktops relay through the first one only', () => {
    const picks = pickHomeWslHosts(['desk-a', 'desk-b'], { 'desk-a': [wsl], 'desk-b': [wsl] })
    expect(picks).toEqual([{ desktopHostId: 'desk-a', host: wsl }])
  })

  it('reads a WSL host through its own desktop when a desktop earlier in Home pairs it as a server', () => {
    const asServer: MobileRelayHost = { ...wsl, hostId: 'runtime:ubuntu-box', wsl: undefined }
    const picks = pickHomeWslHosts(['desk-a', 'desk-b'], { 'desk-a': [asServer], 'desk-b': [wsl] })
    expect(picks).toEqual([{ desktopHostId: 'desk-b', host: wsl }])
    const info = withWslHostAgents({ 'desk-a': desktop([]), 'desk-b': desktop([]) }, picks, [
      [row('runtime:wsl', 'theirs')]
    ])
    // Only its own desktop counts its workspaces.
    expect(info['desk-b']?.totalWorktrees).toBe(2)
    expect(info['desk-a']?.totalWorktrees).toBe(1)
  })

  it('lists a WSL host’s agent beside the desktop’s own same-pane agent, labelled, with no read or clear', () => {
    const own = withWslHostAgents({ desk: desktop([]) }, [], [])
    const info = withWslHostAgents(
      {
        desk: desktop([
          { worktreeId: 'mine', workspaceName: 'mine', repo: 'r', branch: 'b', agent }
        ])
      },
      [{ desktopHostId: 'desk', host: wsl }],
      [[row('runtime:wsl', 'theirs')]]
    )
    expect(withWslHostAgents(own, [], [])).toBe(own)
    const rows = hostAgents(
      { hosts: [{ id: 'desk' }], hostStates: { desk: 'connected' }, worktreeInfo: info, now: 0 },
      'desk'
    ).roots
    expect(rows.map((r) => [r.key, r.entry.executionHost?.label])).toEqual([
      ['desk:pane-1', undefined],
      ['desk:runtime:wsl:pane-1', 'Ubuntu']
    ])
    expect(rows[1]).toMatchObject({ clearable: false, unread: undefined })
  })

  it('counts a WSL host’s listed workspaces and active ones on its desktop’s card', () => {
    const sleeping = { ...row('runtime:wsl', 'idle'), agents: [], status: 'inactive' as const }
    const archived = { ...row('runtime:wsl', 'old'), isArchived: true }
    const busy = { ...row('runtime:wsl', 'busy'), status: 'working' as const }
    const bot = { ...busy, worktreeId: 'bot', botHome: true as const }
    const info = withWslHostAgents(
      { desk: desktop([]) },
      [{ desktopHostId: 'desk', host: wsl }],
      [[busy, sleeping, archived, bot]]
    )
    expect(info.desk).toMatchObject({ totalWorktrees: 3, activeCount: 2 })
    // An offline desktop's card adds nothing: it keeps the desktop-only counts.
    const offline = { desk: { ...desktop([]), agents: undefined } }
    expect(withWslHostAgents(offline, [{ desktopHostId: 'desk', host: wsl }], [[busy]])).toBe(
      offline
    )
  })

  it('lists a paired server’s agents under its name, without read or clear, and adds no counts', () => {
    const busy = { ...row('runtime:mac', 'busy'), status: 'working' as const }
    const info = withWslHostAgents(
      { desk: desktop([]) },
      [{ desktopHostId: 'desk', host: paired }],
      [[busy, { ...row('runtime:mac', 'idle'), agents: [] }]]
    )
    expect(info.desk).toMatchObject({ totalWorktrees: 1, activeCount: 1 })
    const rows = hostAgents(
      { hosts: [{ id: 'desk' }], hostStates: { desk: 'connected' }, worktreeInfo: info, now: 0 },
      'desk'
    ).roots
    expect(rows.map((r) => [r.key, r.entry.executionHost?.label])).toEqual([
      ['desk:runtime:mac:pane-1', 'Build Mac']
    ])
    expect(rows[0]).toMatchObject({ clearable: false, unread: undefined })
  })

  // B relays A, which the phone also pairs with directly, and C, which only B reaches.
  it('lists an agent once, by the live direct pairing, else by the relayed copy', () => {
    const live = (hostId: string, agents: RuntimeWorktreeAgentRow[]): HostWorktreeInfo => {
      const workspace = { worktreeId: 'example-workspace', repo: 'r', branch: 'b', agents }
      const entries = homeAgentEntries([{ ...workspace, displayName: 'example-workspace' }])
      const data = { totalWorktrees: 1, activeCount: 1, agents: entries }
      const info = homeWorktreeInfo(hostId, { data, dataUpdatedAt: 1, failed: false }, () => true)
      if (!info) {
        throw new Error('no worktree info')
      }
      return info
    }
    const own = { A: live('A', [agent]), B: live('B', [{ ...agent, paneKey: 'pane-b' }]) }
    const relayed = (id: string, runtimeId?: string): MobileRelayHost => ({
      ...paired,
      hostId: `runtime:${id}`,
      label: id,
      installationId: `install-${id}`,
      ...(runtimeId ? { runtimeId } : {})
    })
    const active = (
      state: ConnectionState,
      options: { info?: Readonly<Record<string, HostWorktreeInfo>>; relayedRuntime?: string } = {}
    ): string[] => {
      const relayedA = relayed('a', options.relayedRuntime)
      const picks = pickHomeWslHosts(['A', 'B'], { A: [], B: [relayedA, relayed('c')] })
      // C's session has A's workspace name and pane key: only the server tells them apart.
      const rows = [
        [row('runtime:a', 'example-workspace')],
        [row('runtime:c', 'example-workspace')]
      ]
      const pairings = new Map([['A', { installationId: 'install-a', runtimeId: 'run-a' }]])
      const hostStates = { A: state, B: 'connected' as const }
      const info = options.info ?? own
      const worktreeInfo = withWslHostAgents(info, picks, rows, { pairings, hostStates })
      const input = { hosts: [{ id: 'A' }, { id: 'B' }], hostStates, worktreeInfo, now: 0 }
      // Home gave up on a disconnected A, so its last rows go; a redialing A's hold their place.
      return selectActiveAgents(input, (hostId) => hostId !== 'A' || state !== 'disconnected')
        .map((r) => r.key)
        .sort()
    }
    const direct = ['A:pane-1', 'B:pane-b', 'B:runtime:c:pane-1']
    const viaB = ['B:pane-b', 'B:runtime:a:pane-1', 'B:runtime:c:pane-1']
    const both = ['A:pane-1', ...viaB]
    expect(active('connected')).toEqual(direct)
    expect(active('connected', { relayedRuntime: 'run-a' })).toEqual(direct)
    // While A redials its row is only last seen, so B's live relayed row shows beside it.
    expect(active('reconnecting')).toEqual(both)
    expect(active('disconnected')).toEqual(viaB)
    // Connected, but A's list has not landed yet.
    expect(active('connected', { info: { B: own.B } })).toEqual(viaB)
    // A clone of A's store, served by another process, is another computer's agent (#63444).
    expect(active('connected', { relayedRuntime: 'run-clone' })).toEqual(both)
  })

  it('hides a relayed copy still naming the process id a direct reconnect replaced', () => {
    const live = (hostId: string, agents: RuntimeWorktreeAgentRow[]): HostWorktreeInfo => {
      const workspace = { worktreeId: 'example-workspace', repo: 'r', branch: 'b', agents }
      const entries = homeAgentEntries([{ ...workspace, displayName: 'example-workspace' }])
      const data = { totalWorktrees: 1, activeCount: 1, agents: entries }
      const info = homeWorktreeInfo(hostId, { data, dataUpdatedAt: 1, failed: false }, () => true)
      if (!info) {
        throw new Error('no worktree info')
      }
      return info
    }
    recordHostInstallation('A', 'install-a', 'run-old')
    recordHostInstallation('A', 'install-a', 'run-a')
    const relayedA: MobileRelayHost = {
      ...paired,
      hostId: 'runtime:a',
      label: 'a',
      installationId: 'install-a',
      runtimeId: 'run-old'
    }
    const picks = pickHomeWslHosts(['A', 'B'], { A: [], B: [relayedA] })
    const rows = [[row('runtime:a', 'example-workspace')]]
    const pairings = new Map([['A', { installationId: 'install-a', runtimeId: 'run-a' }]])
    const hostStates = { A: 'connected' as const, B: 'connected' as const }
    const worktreeInfo = withWslHostAgents(
      { A: live('A', [agent]), B: live('B', [{ ...agent, paneKey: 'pane-b' }]) },
      picks,
      rows,
      { pairings, hostStates }
    )
    const keys = selectActiveAgents(
      { hosts: [{ id: 'A' }, { id: 'B' }], hostStates, worktreeInfo, now: 0 },
      () => true
    )
      .map((r) => r.key)
      .sort()
    expect(keys).toEqual(['A:pane-1', 'B:pane-b'])

    // A's relay is still useful after A disconnects, even while a clone is connected.
    pairings.set('clone', { installationId: 'install-a', runtimeId: 'run-clone' })
    const disconnectedStates = {
      ...hostStates,
      A: 'disconnected' as const,
      clone: 'connected' as const
    }
    const afterDisconnect = withWslHostAgents(
      {
        A: live('A', [agent]),
        B: live('B', [{ ...agent, paneKey: 'pane-b' }]),
        clone: live('clone', [{ ...agent, paneKey: 'pane-clone' }])
      },
      picks,
      rows,
      { pairings, hostStates: disconnectedStates }
    )
    const viaB = selectActiveAgents(
      {
        hosts: [{ id: 'A' }, { id: 'B' }, { id: 'clone' }],
        hostStates: disconnectedStates,
        worktreeInfo: afterDisconnect,
        now: 0
      },
      (hostId) => hostId !== 'A'
    )
      .map((r) => r.key)
      .sort()
    expect(viaB).toEqual(['B:pane-b', 'B:runtime:a:pane-1', 'clone:pane-clone'])
  })

  it('keeps a live clone’s relay after an explicit re-pair to another copy of the store', () => {
    const live = (hostId: string, agents: RuntimeWorktreeAgentRow[]): HostWorktreeInfo => {
      const workspace = { worktreeId: 'example-workspace', repo: 'r', branch: 'b', agents }
      const entries = homeAgentEntries([{ ...workspace, displayName: 'example-workspace' }])
      const data = { totalWorktrees: 1, activeCount: 1, agents: entries }
      const info = homeWorktreeInfo(hostId, { data, dataUpdatedAt: 1, failed: false }, () => true)
      if (!info) {
        throw new Error('no worktree info')
      }
      return info
    }
    // Pairing reuse of host A: X (run-old) → Y (run-a) must not mark X stale.
    recordHostInstallation('A', 'install-a', 'run-old')
    recordHostInstallation('A', 'install-a', 'run-a', { endpointReplacement: true })
    const relayedX: MobileRelayHost = {
      ...paired,
      hostId: 'runtime:a',
      label: 'a',
      installationId: 'install-a',
      runtimeId: 'run-old'
    }
    const picks = pickHomeWslHosts(['A', 'B'], { A: [], B: [relayedX] })
    const rows = [[row('runtime:a', 'example-workspace')]]
    const pairings = new Map([['A', { installationId: 'install-a', runtimeId: 'run-a' }]])
    const hostStates = { A: 'connected' as const, B: 'connected' as const }
    const worktreeInfo = withWslHostAgents(
      { A: live('A', [agent]), B: live('B', [{ ...agent, paneKey: 'pane-b' }]) },
      picks,
      rows,
      { pairings, hostStates }
    )
    const keys = selectActiveAgents(
      { hosts: [{ id: 'A' }, { id: 'B' }], hostStates, worktreeInfo, now: 0 },
      () => true
    )
      .map((r) => r.key)
      .sort()
    expect(keys).toEqual(['A:pane-1', 'B:pane-b', 'B:runtime:a:pane-1'])
  })

  it('clears prior restart stale history when an explicit re-pair replaces the endpoint', () => {
    const live = (hostId: string, agents: RuntimeWorktreeAgentRow[]): HostWorktreeInfo => {
      const workspace = { worktreeId: 'example-workspace', repo: 'r', branch: 'b', agents }
      const entries = homeAgentEntries([{ ...workspace, displayName: 'example-workspace' }])
      const data = { totalWorktrees: 1, activeCount: 1, agents: entries }
      const info = homeWorktreeInfo(hostId, { data, dataUpdatedAt: 1, failed: false }, () => true)
      if (!info) {
        throw new Error('no worktree info')
      }
      return info
    }
    // Restart X→Y marks X stale, then re-pair to clone Z must drop that history.
    recordHostInstallation('A', 'install-a', 'run-x')
    recordHostInstallation('A', 'install-a', 'run-y')
    recordHostInstallation('A', 'install-a', 'run-z', { endpointReplacement: true })
    const relayedX: MobileRelayHost = {
      ...paired,
      hostId: 'runtime:a',
      label: 'a',
      installationId: 'install-a',
      runtimeId: 'run-x'
    }
    const picks = pickHomeWslHosts(['A', 'B'], { A: [], B: [relayedX] })
    const rows = [[row('runtime:a', 'example-workspace')]]
    const pairings = new Map([['A', { installationId: 'install-a', runtimeId: 'run-z' }]])
    const hostStates = { A: 'connected' as const, B: 'connected' as const }
    const worktreeInfo = withWslHostAgents(
      { A: live('A', [agent]), B: live('B', [{ ...agent, paneKey: 'pane-b' }]) },
      picks,
      rows,
      { pairings, hostStates }
    )
    const keys = selectActiveAgents(
      { hosts: [{ id: 'A' }, { id: 'B' }], hostStates, worktreeInfo, now: 0 },
      () => true
    )
      .map((r) => r.key)
      .sort()
    expect(keys).toEqual(['A:pane-1', 'B:pane-b', 'B:runtime:a:pane-1'])
  })

  it('clears stale history on re-pair even when the recorded runtime id is unchanged', () => {
    const live = (hostId: string, agents: RuntimeWorktreeAgentRow[]): HostWorktreeInfo => {
      const workspace = { worktreeId: 'example-workspace', repo: 'r', branch: 'b', agents }
      const entries = homeAgentEntries([{ ...workspace, displayName: 'example-workspace' }])
      const data = { totalWorktrees: 1, activeCount: 1, agents: entries }
      const info = homeWorktreeInfo(hostId, { data, dataUpdatedAt: 1, failed: false }, () => true)
      if (!info) {
        throw new Error('no worktree info')
      }
      return info
    }
    // Restart X→Y, then re-pair reporting the same Y must still clear X.
    recordHostInstallation('A', 'install-a', 'run-x')
    recordHostInstallation('A', 'install-a', 'run-y')
    recordHostInstallation('A', 'install-a', 'run-y', { endpointReplacement: true })
    const relayedX: MobileRelayHost = {
      ...paired,
      hostId: 'runtime:a',
      label: 'a',
      installationId: 'install-a',
      runtimeId: 'run-x'
    }
    const picks = pickHomeWslHosts(['A', 'B'], { A: [], B: [relayedX] })
    const rows = [[row('runtime:a', 'example-workspace')]]
    const pairings = new Map([['A', { installationId: 'install-a', runtimeId: 'run-y' }]])
    const hostStates = { A: 'connected' as const, B: 'connected' as const }
    const worktreeInfo = withWslHostAgents(
      { A: live('A', [agent]), B: live('B', [{ ...agent, paneKey: 'pane-b' }]) },
      picks,
      rows,
      { pairings, hostStates }
    )
    const keys = selectActiveAgents(
      { hosts: [{ id: 'A' }, { id: 'B' }], hostStates, worktreeInfo, now: 0 },
      () => true
    )
      .map((r) => r.key)
      .sort()
    expect(keys).toEqual(['A:pane-1', 'B:pane-b', 'B:runtime:a:pane-1'])
  })

  it('names a server too large for one reply on its desktop’s card, with no agents or counts', () => {
    const info = withWslHostAgents(
      { desk: desktop([]) },
      [
        { desktopHostId: 'desk', host: paired },
        { desktopHostId: 'desk', host: wsl }
      ],
      [HOME_ROWS_TOO_LARGE, [row('runtime:wsl', 'wsl-wt')]]
    )
    expect(info.desk?.tooLargeHosts).toEqual([{ hostId: 'runtime:mac', label: 'Build Mac' }])
    expect(info.desk?.agents?.map((entry) => entry.executionHost?.id)).toEqual(['runtime:wsl'])
    expect(info.desk?.totalWorktrees).toBe(2)
  })
})
