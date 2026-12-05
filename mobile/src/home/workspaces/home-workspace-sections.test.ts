import { describe, expect, it, vi } from 'vitest'
import type { MobileRelayHost } from '../../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type { HostWorktreeInfo } from '../../worktree/catalog/home-worktree-info'
import type { ServerWorkspaces } from '../../worktree/execution-hosts/server-workspaces'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import { buildHomeWorkspaceSections } from './home-workspace-sections'

// The relay-hosts feed the server rows module shares imports AppState.
vi.mock('react-native', () => ({ Platform: { OS: 'ios' }, AppState: {} }))

const NOW = 10_000_000

function row(worktreeId: string, extra: Partial<Worktree> = {}): Worktree {
  return {
    worktreeId,
    repoId: 'repo',
    repo: 'repo',
    branch: worktreeId,
    displayName: worktreeId,
    path: `/src/${worktreeId}`,
    liveTerminalCount: 0,
    hasAttachedPty: false,
    unread: false,
    isPinned: false,
    linkedPR: null,
    ...extra
  }
}

function info(hostId: string, rows: Worktree[]): HostWorktreeInfo {
  return { hostId, totalWorktrees: rows.length, activeCount: 0, rows }
}

function server(id: string, installationId?: string): MobileRelayHost {
  return {
    hostId: `runtime:${id}`,
    label: id,
    health: 'available',
    relay: 'ready',
    ...(installationId ? { installationId } : {})
  }
}

function relayed(
  servers: MobileRelayHost[],
  rows: Worktree[],
  hiddenHostIds?: string[]
): ServerWorkspaces {
  return { hosts: servers, worktrees: rows, ...(hiddenHostIds ? { hiddenHostIds } : {}) }
}

const titles = (sections: ReturnType<typeof buildHomeWorkspaceSections>) =>
  sections.map((section) => ({
    key: section.key,
    rows: section.rows?.map((entry) => entry.worktreeId) ?? null
  }))

describe('buildHomeWorkspaceSections', () => {
  it('lists every paired computer, newest first, without archived rows or bot homes', () => {
    const sections = buildHomeWorkspaceSections({
      hosts: [{ id: 'mac' }, { id: 'linux' }],
      worktreeInfo: {
        mac: info('mac', [
          row('old', { lastActivityAt: NOW - 5000 }),
          row('new', { lastActivityAt: NOW - 1000 }),
          row('archived', { isArchived: true }),
          row('bot', { botHome: true })
        ]),
        linux: info('linux', [row('main')])
      },
      serverWorkspaces: {},
      hostFilter: null,
      now: NOW
    })
    expect(titles(sections)).toEqual([
      { key: 'mac', rows: ['new', 'old'] },
      { key: 'linux', rows: ['main'] }
    ])
  })

  it('keeps a section for a computer whose list is not read yet', () => {
    const sections = buildHomeWorkspaceSections({
      hosts: [{ id: 'mac' }],
      worktreeInfo: {},
      serverWorkspaces: {},
      hostFilter: null,
      now: NOW
    })
    expect(titles(sections)).toEqual([{ key: 'mac', rows: null }])
  })

  it('lists a relayed server under the computer that relays it', () => {
    const devbox = server('devbox', 'install-devbox')
    const sections = buildHomeWorkspaceSections({
      hosts: [{ id: 'mac' }],
      worktreeInfo: { mac: info('mac', [row('local')]) },
      serverWorkspaces: {
        mac: relayed([devbox], [row('remote', { hostId: devbox.hostId })])
      },
      hostFilter: null,
      now: NOW
    })
    expect(titles(sections)).toEqual([
      { key: 'mac', rows: ['local'] },
      { key: 'mac\nruntime:devbox', rows: ['remote'] }
    ])
    expect(sections[1]?.server).toBe(devbox)
  })

  it('lists a server the phone also pairs with directly only under that pairing', () => {
    const devbox = server('devbox', 'install-devbox')
    const sections = buildHomeWorkspaceSections({
      hosts: [{ id: 'mac' }, { id: 'devbox-direct' }],
      worktreeInfo: {
        mac: info('mac', [row('local')]),
        'devbox-direct': info('devbox-direct', [row('remote')])
      },
      serverWorkspaces: {
        mac: relayed([devbox], [row('remote', { hostId: devbox.hostId })], [devbox.hostId])
      },
      hostFilter: null,
      now: NOW
    })
    expect(titles(sections)).toEqual([
      { key: 'mac', rows: ['local'] },
      { key: 'devbox-direct', rows: ['remote'] }
    ])
  })

  it('lists a server two computers relay once, under the first', () => {
    const viaMac = server('devbox-a', 'install-devbox')
    const viaLaptop = server('devbox-b', 'install-devbox')
    const sections = buildHomeWorkspaceSections({
      hosts: [{ id: 'mac' }, { id: 'laptop' }],
      worktreeInfo: { mac: info('mac', []), laptop: info('laptop', []) },
      serverWorkspaces: {
        mac: relayed([viaMac], [row('remote', { hostId: viaMac.hostId })]),
        laptop: relayed([viaLaptop], [row('remote', { hostId: viaLaptop.hostId })])
      },
      hostFilter: null,
      now: NOW
    })
    expect(titles(sections)).toEqual([
      { key: 'mac', rows: [] },
      { key: 'mac\nruntime:devbox-a', rows: ['remote'] },
      { key: 'laptop', rows: [] }
    ])
  })

  it('shows one computer and the servers it relays when filtered to it', () => {
    const viaMac = server('devbox-a', 'install-devbox')
    const viaLaptop = server('devbox-b', 'install-devbox')
    const sections = buildHomeWorkspaceSections({
      hosts: [{ id: 'mac' }, { id: 'laptop' }],
      worktreeInfo: { mac: info('mac', []), laptop: info('laptop', [row('notes')]) },
      serverWorkspaces: {
        mac: relayed([viaMac], [row('remote', { hostId: viaMac.hostId })]),
        laptop: relayed([viaLaptop], [row('remote', { hostId: viaLaptop.hostId })])
      },
      hostFilter: 'laptop',
      now: NOW
    })
    expect(titles(sections)).toEqual([
      { key: 'laptop', rows: ['notes'] },
      { key: 'laptop\nruntime:devbox-b', rows: ['remote'] }
    ])
  })
})
