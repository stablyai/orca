import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  replaceRecordEntries,
  replaceTabBuckets
} from '@/store/record-transitions/keyed-record-transitions'
import * as tabOwnerIndex from '@/store/terminals/ownership/terminal-tab-owner-index'
import type { PaneForegroundAgentEntry } from '@/store/slices/agent-status/pane-authority/pane-foreground-agent'
import type { AgentHookConsentTarget } from '../../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { TerminalTab } from '../../../../shared/workspace-layout/terminal-tab-types'

const { testStore } = await vi.hoisted(async () => {
  const { create } = await import('zustand')
  return { testStore: create<Record<string, unknown>>(() => ({})) }
})
vi.mock('@/store/index', () => ({ useAppStore: testStore }))

import { watchAgentHookConsentArrivals } from './agent-hook-consent-arrivals'

function makeTab(worktreeId: string, id: string, extra: Partial<TerminalTab> = {}): TerminalTab {
  return {
    id,
    worktreeId,
    ptyId: null,
    title: 'shell',
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: 0,
    ...extra
  }
}

function resetStore(overrides: Record<string, unknown> = {}): void {
  testStore.setState({
    repos: [],
    worktreesByRepo: {},
    detectedWorktreesByRepo: {},
    folderWorkspaces: [],
    projectGroups: [],
    tabsByWorktree: {},
    paneForegroundAgentByPaneKey: {},
    agentLaunchConfigByPaneKey: {},
    settings: {},
    ...overrides
  })
}

const unsubscribers: (() => void)[] = []

afterEach(() => {
  for (const stop of unsubscribers.splice(0)) {
    stop()
  }
  vi.restoreAllMocks()
  resetStore()
})

describe('watchAgentHookConsentArrivals', () => {
  it('waits for resolved local ownership, rechecks on hydration, and excludes remote and WSL panes', () => {
    const remoteWt = 'repo-remote::wt-1'
    const runtimeWt = 'repo-runtime::wt-1'
    const localWt = 'repo-local::wt-1'
    const wslWt = 'repo-wsl::wt-1'
    const initialTabs: Record<string, TerminalTab[]> = {
      [remoteWt]: [makeTab(remoteWt, 'tab-remote', { launchAgent: 'claude' })],
      [runtimeWt]: [makeTab(runtimeWt, 'tab-runtime', { launchAgent: 'gemini' })],
      [localWt]: [makeTab(localWt, 'tab-local', { launchAgent: 'codex' })]
    }
    resetStore({
      tabsByWorktree: initialTabs,
      paneForegroundAgentByPaneKey: {
        'tab-local:1': {
          agent: 'claude-agent-teams',
          agentEvidence: 'process-read',
          shellForeground: false
        } satisfies PaneForegroundAgentEntry
      }
    })

    const arrived: AgentHookConsentTarget[] = []
    unsubscribers.push(
      watchAgentHookConsentArrivals(
        (agent) => !arrived.includes(agent),
        (agent) => arrived.push(agent)
      )
    )
    // Nothing hydrated yet: unresolved ownership must never fall back to local.
    expect(arrived).toEqual([])

    // Hydrate remote SSH and runtime repos: still zero local arrivals.
    testStore.setState({
      repos: [
        { id: 'repo-remote', path: '/srv/a', connectionId: 'ssh-box' },
        { id: 'repo-runtime', path: '/srv/b', executionHostId: 'runtime:env-1' }
      ],
      worktreesByRepo: {
        'repo-remote': [{ id: remoteWt, repoId: 'repo-remote', path: '/srv/a' }],
        'repo-runtime': [
          {
            id: runtimeWt,
            repoId: 'repo-runtime',
            path: '/srv/b',
            hostId: 'runtime:env-1'
          }
        ]
      }
    })
    expect(arrived).toEqual([])

    // Hydrate local repo: pending local tab + pane resolve and report once.
    const hydratedRepos = [
      { id: 'repo-remote', path: '/srv/a', connectionId: 'ssh-box' },
      { id: 'repo-runtime', path: '/srv/b', executionHostId: 'runtime:env-1' },
      { id: 'repo-local', path: '/home/dev/local' }
    ]
    const hydratedWorktrees = {
      'repo-remote': [{ id: remoteWt, repoId: 'repo-remote', path: '/srv/a' }],
      'repo-runtime': [
        {
          id: runtimeWt,
          repoId: 'repo-runtime',
          path: '/srv/b',
          hostId: 'runtime:env-1'
        }
      ],
      'repo-local': [{ id: localWt, repoId: 'repo-local', path: '/home/dev/local' }]
    }
    testStore.setState({ repos: hydratedRepos, worktreesByRepo: hydratedWorktrees })
    expect(arrived).toEqual(['codex', 'claude'])

    // On Windows, WSL UNC paths and WSL shells are excluded while native local panes count.
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Windows NT 10.0; Win64)')
    testStore.setState({
      repos: [...hydratedRepos, { id: 'repo-wsl', path: '\\\\wsl$\\Ubuntu\\proj' }],
      worktreesByRepo: {
        ...hydratedWorktrees,
        'repo-wsl': [{ id: wslWt, repoId: 'repo-wsl', path: '\\\\wsl$\\Ubuntu\\proj' }]
      },
      tabsByWorktree: replaceTabBuckets(initialTabs, [
        [wslWt, [makeTab(wslWt, 'tab-wsl-unc', { launchAgent: 'cursor' })]],
        [
          localWt,
          [
            makeTab(localWt, 'tab-local', { launchAgent: 'codex' }),
            makeTab(localWt, 'tab-wsl-shell', {
              launchAgent: 'cursor',
              shellOverride: 'wsl.exe'
            })
          ]
        ]
      ])
    })
    expect(arrived).toEqual(['codex', 'claude'])
  })

  it('handles late tab arrival without rescanning unchanged panes on metadata-only tab updates', () => {
    const repos: { id: string; path: string }[] = []
    const worktreesByRepo: Record<string, { id: string; repoId: string; path: string }[]> = {}
    const tabsByWorktree: Record<string, TerminalTab[]> = {}
    const paneForegroundAgentByPaneKey: Record<string, PaneForegroundAgentEntry> = {}
    const agentLaunchConfigByPaneKey: Record<string, { identity: { agentType: string } }> = {}

    for (let i = 0; i < 100; i += 1) {
      const repoId = `r-${i}`
      const wtId = `${repoId}::wt`
      const tabId = `tab-${i}`
      repos.push({ id: repoId, path: `/local/${i}` })
      worktreesByRepo[repoId] = [{ id: wtId, repoId, path: `/local/${i}` }]
      tabsByWorktree[wtId] = [makeTab(wtId, tabId)]
      paneForegroundAgentByPaneKey[`${tabId}:1`] = {
        agent: 'claude',
        agentEvidence: 'process-read',
        shellForeground: false
      }
      agentLaunchConfigByPaneKey[`${tabId}:1`] = { identity: { agentType: 'codex' } }
    }
    resetStore({
      repos,
      worktreesByRepo,
      tabsByWorktree,
      paneForegroundAgentByPaneKey,
      agentLaunchConfigByPaneKey
    })

    const arrived: AgentHookConsentTarget[] = []
    unsubscribers.push(
      watchAgentHookConsentArrivals(
        (agent) => !arrived.includes(agent),
        (agent) => arrived.push(agent)
      )
    )
    expect(arrived).toEqual(['claude', 'codex'])

    const ownerSpy = vi.spyOn(tabOwnerIndex, 'getTerminalTabOwnerWorktreeId')
    // Metadata-only tab title replacement across 100 panes must not scan panes or query owners.
    const nextTabs = replaceTabBuckets(tabsByWorktree, [
      ['r-0::wt', [makeTab('r-0::wt', 'tab-0', { title: 'running tests' })]]
    ])
    testStore.setState({ tabsByWorktree: nextTabs })
    expect(ownerSpy).not.toHaveBeenCalled()

    // A pane arriving before its tab resolves once that tab lands.
    const lateEntry: PaneForegroundAgentEntry = {
      agent: 'gemini',
      agentEvidence: 'process-read',
      shellForeground: false
    }
    testStore.setState({
      paneForegroundAgentByPaneKey: replaceRecordEntries(paneForegroundAgentByPaneKey, [
        ['tab-late:1', lateEntry]
      ])
    })
    expect(arrived).toEqual(['claude', 'codex'])
    expect(ownerSpy).toHaveBeenCalledTimes(1)

    ownerSpy.mockClear()
    testStore.setState({
      tabsByWorktree: replaceTabBuckets(nextTabs, [
        [
          'r-0::wt',
          [makeTab('r-0::wt', 'tab-0', { title: 'running tests' }), makeTab('r-0::wt', 'tab-late')]
        ]
      ])
    })
    expect(arrived).toEqual(['claude', 'codex', 'gemini'])
    expect(ownerSpy).not.toHaveBeenCalled()
  })
})
