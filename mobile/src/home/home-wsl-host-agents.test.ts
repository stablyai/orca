import { describe, expect, it } from 'vitest'
import type { MobileRelayHost } from '../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type { RuntimeWorktreeAgentRow } from '../../../src/shared/worktree/catalog/runtime-worktree-contracts'
import type { HostWorktreeInfo } from '../worktree/catalog/home-worktree-info'
import type { Worktree } from '../worktree/workspace-list/workspace-list-types'
import { hostAgents } from '../agents/agent-list-rows'
import { HOME_ROWS_TOO_LARGE, pickHomeWslHosts, withWslHostAgents } from './home-wsl-host-agents'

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
  // Known limit: copies of one store (a cloned machine image) share an installation id and list as one.
  it('lists hosts that share an installation id once, even when they are different machines', () => {
    const twin: MobileRelayHost = { ...paired, hostId: 'runtime:mac-clone', label: 'Clone Mac' }
    const picks = pickHomeWslHosts(['desk-a', 'desk-b'], { 'desk-a': [paired], 'desk-b': [twin] })
    expect(picks).toEqual([{ desktopHostId: 'desk-a', host: paired }])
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
