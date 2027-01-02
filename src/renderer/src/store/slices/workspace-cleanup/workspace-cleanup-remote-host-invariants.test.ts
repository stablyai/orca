import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { WorkspaceCleanupCandidate } from '#shared/workspace-cleanup/workspace-cleanup'
import type { WindowWorkspaceRef } from '#shared/window-ownership/window-claims'
import type { OtherWindowTabOverview } from '#shared/window-ownership/window-ownership-contracts'
import { getWorkspaceCleanupGroup } from '#shared/workspace-cleanup/workspace-cleanup-groups'
import { getWorkspaceCleanupCandidateIdentity } from '#shared/workspace-cleanup/workspace-cleanup-host-identity'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { toRemoteRuntimePtyId } from '#shared/remote-runtime/remote-runtime-pty-id'
import type {
  BrowserPage,
  BrowserWorkspace
} from '#shared/browser/workspaces/browser-workspace-types'
import type { OpenFile } from '../editor/types/open-file'
import type { TerminalTab } from '#shared/workspace-layout/terminal-tab-types'

const mockApi = {
  pty: {
    hasChildProcesses: vi.fn<(_id: string) => Promise<boolean>>().mockResolvedValue(false),
    getForegroundProcess: vi.fn<(_id: string) => Promise<string | null>>().mockResolvedValue(null)
  }
}

// @ts-expect-error -- minimal window.api stub for local PTY probing
globalThis.window = { api: mockApi }

import { createTestStore, seedStore } from '../../testing/app-store-test-fixture'
import { makeUnifiedTab } from '../tabs/tab-group.test-fixture'
import {
  assertWorkspaceCleanupAgentStopApproved,
  getWorkspaceCleanupAgentEvidence
} from './workspace-cleanup-agent-evidence'
import { makeWorktree } from '../worktrees/worktree.test-fixture'
import type { AppState } from '../../types'
import {
  enrichWorkspaceCleanupCandidates,
  enrichWorkspaceCleanupCandidatesWithCache,
  type WorkspaceCleanupEnrichmentCacheEntry
} from './workspace-cleanup-candidate-enrichment'
import { evaluateWorkspaceCleanupPreflight } from './workspace-cleanup-removal-targets'
import {
  probeTerminalLiveness,
  shouldPreserveCleanupInspection
} from './workspace-cleanup-local-evidence'
import { canForgetWorkspaceCleanupCandidateLocally } from '@/components/workspace-cleanup/removal/workspace-cleanup-forget-eligibility'
import { getWorkspaceCleanupCandidateAccessibleName } from '@/components/workspace-cleanup/candidate-list/workspace-cleanup-host-label'
import { buildWorkspaceCleanupPickRows } from '@/components/workspace-cleanup/browse/workspace-cleanup-presets'
import { getWorktreeVisitKey } from '@/lib/workspace/activation/worktree-visit-recency'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import { setPureClientServerEnvironment } from '@/runtime/web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { applyWebSessionTabsSnapshot } from '@/runtime/web-session-tabs-sync/snapshots/snapshot-api'
import {
  makeSnapshot,
  resetWebSessionTabsSyncTestState
} from '@/runtime/web-session-tabs-sync/testing/web-session-tabs-sync.test-fixture'
import { resetMirroredTerminalTabsForTests } from '@/runtime/web-session-tabs-sync/terminal-handles/mirrored-terminal-tab-index'

const NOW = 1_700_000_000_000
const WT = 'repo1::/shared/workspace'
const LOCAL: ExecutionHostId = 'local'
const REMOTE: ExecutionHostId = 'runtime:env-1'
const SSH: ExecutionHostId = 'ssh:devbox'

const makeCandidate = (
  executionHostId: ExecutionHostId,
  overrides: Partial<WorkspaceCleanupCandidate> = {}
): WorkspaceCleanupCandidate => ({
  worktreeId: WT,
  repoId: 'repo1',
  repoName: 'Repo 1',
  connectionId: executionHostId === SSH ? 'devbox' : null,
  executionHostId,
  displayName: 'shared',
  branch: 'feat/test',
  path: '/shared/workspace',
  reasons: ['inactive'],
  blockers: [],
  lastActivityAt: NOW - 40 * 86_400_000,
  localContext: {
    terminalTabCount: 0,
    cleanEditorTabCount: 0,
    browserTabCount: 0,
    diffCommentCount: 0,
    newestDiffCommentAt: null
  },
  git: { clean: true, upstreamAhead: 0, upstreamBehind: 0, checkedAt: NOW },
  fingerprint: `fp-${executionHostId}`,
  ...overrides
})

const makeFile = (id: string, extra: Partial<OpenFile> = {}): OpenFile => ({
  id,
  filePath: `/shared/workspace/${id}.ts`,
  relativePath: `${id}.ts`,
  worktreeId: WT,
  language: 'typescript',
  isDirty: false,
  mode: 'edit',
  ...extra
})

const makeTab = (id: string, title: string, ptyId: string | null = null): TerminalTab => ({
  id,
  ptyId,
  worktreeId: WT,
  title,
  customTitle: null,
  color: null,
  sortOrder: 0,
  createdAt: NOW
})

const makeBrowser = (id: string, envId: string | null): [BrowserWorkspace, BrowserPage] => {
  const shared = {
    worktreeId: WT,
    url: `https://${id}.test`,
    title: id,
    loading: false,
    faviconUrl: null,
    canGoBack: false,
    canGoForward: false,
    loadError: null,
    createdAt: NOW
  }
  return [
    { id, ...shared },
    { id: `p-${id}`, workspaceId: id, ...shared, browserRuntimeEnvironmentId: envId }
  ]
}

const setWebClient = (value?: boolean): void => {
  if (value === undefined) {
    Reflect.deleteProperty(globalThis, '__ORCA_WEB_CLIENT__')
  } else {
    Reflect.set(globalThis, '__ORCA_WEB_CLIENT__', value)
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  setWebClient(undefined)
  mockApi.pty.hasChildProcesses.mockReset().mockResolvedValue(false)
  mockApi.pty.getForegroundProcess.mockReset().mockResolvedValue(null)
})

afterEach(() => {
  vi.useRealTimers()
  vi.clearAllMocks()
  setWebClient(undefined)
  setPureClientServerEnvironment('env-1', null)
  resetMirroredTerminalTabsForTests()
  resetWebSessionTabsSyncTestState()
})

describe('remote-host workspace cleanup invariants', () => {
  it('still requires stop approval on the worker host when the status drops before Dispatch finishes', () => {
    const store = createTestStore()
    const tab = makeTab('worker', '✳ Claude Code', 'pty-1')
    const leafId = '11111111-1111-4111-8111-111111111111'
    const paneKey = `${tab.id}:${leafId}`
    seedStore(store, {
      worktreesByRepo: {
        repo1: [
          makeWorktree({ id: WT, repoId: 'repo1', path: '/shared/workspace', hostId: LOCAL }),
          makeWorktree({ id: WT, repoId: 'repo1', path: '/shared/workspace', hostId: REMOTE })
        ]
      },
      tabsByWorktree: { [WT]: [tab] },
      unifiedTabsByWorktree: {
        [WT]: [
          makeUnifiedTab({ id: tab.id, worktreeId: WT, groupId: 'group', executionHostId: LOCAL })
        ]
      },
      ptyIdsByTabId: { [tab.id]: ['pty-1'] },
      terminalLayoutsByTabId: {
        [tab.id]: {
          root: { type: 'leaf', leafId },
          activeLeafId: leafId,
          expandedLeafId: null,
          ptyIdsByLeafId: { [leafId]: 'pty-1' }
        }
      }
    })
    store
      .getState()
      .setAgentStatus(paneKey, { agentType: 'claude', state: 'working', prompt: 'review' })
    const dispatch = {
      [paneKey]: { taskId: 'task', dispatchId: 'job', dispatchStatus: 'dispatched' as const }
    }
    store.getState().setRuntimeAgentOrchestrationByPaneKey(dispatch)
    store.getState().removeAgentStatus(paneKey)
    const local = makeCandidate(LOCAL)
    const remote = makeCandidate(REMOTE)
    const state = store.getState()
    expect(() => assertWorkspaceCleanupAgentStopApproved(state, local, undefined)).toThrow()
    expect(() => assertWorkspaceCleanupAgentStopApproved(state, remote, undefined)).not.toThrow()
    expect(() =>
      assertWorkspaceCleanupAgentStopApproved(state, local, { ...local, blockers: ['live-agent'] })
    ).not.toThrow()
    const moveWorker = (ptyId: string) =>
      store.setState({
        ptyIdsByTabId: { [tab.id]: [ptyId] },
        terminalLayoutsByTabId: {
          [tab.id]: {
            ...state.terminalLayoutsByTabId[tab.id],
            ptyIdsByLeafId: { [leafId]: ptyId }
          }
        }
      })
    store.getState().setRuntimeAgentOrchestrationByPaneKey({})
    store.getState().setRuntimeAgentOrchestrationByPaneKey(dispatch, REMOTE)
    moveWorker(toRemoteRuntimePtyId('worker', 'env-1'))
    expect(() =>
      assertWorkspaceCleanupAgentStopApproved(store.getState(), local, undefined)
    ).not.toThrow()
    expect(() =>
      assertWorkspaceCleanupAgentStopApproved(store.getState(), remote, {
        ...local,
        blockers: ['live-agent']
      })
    ).toThrow()
    expect(() =>
      assertWorkspaceCleanupAgentStopApproved(store.getState(), remote, {
        ...remote,
        blockers: ['live-agent']
      })
    ).not.toThrow()
    store.setState({ unifiedTabsByWorktree: {} })
    expect(() =>
      assertWorkspaceCleanupAgentStopApproved(store.getState(), remote, undefined)
    ).toThrow()
    moveWorker(toRemoteRuntimePtyId('worker'))
    const twins = new Set([LOCAL, REMOTE])
    for (const candidate of [local, remote]) {
      expect(() =>
        assertWorkspaceCleanupAgentStopApproved(
          store.getState(),
          candidate,
          { ...candidate, blockers: ['live-agent'] },
          twins
        )
      ).toThrow()
    }
    store.setState({ ptyIdsByTabId: { [tab.id]: [] } })
    expect(() =>
      assertWorkspaceCleanupAgentStopApproved(store.getState(), local, undefined)
    ).not.toThrow()
  })

  it.each([null, undefined])(
    'asks before stopping a paired agent whose workspace another window draws (server connection %s)',
    (connectionId) => {
      setPureClientServerEnvironment('env-1', () => true)
      const leafId = '11111111-1111-4111-8111-111111111111'
      const remote = makeCandidate(REMOTE)
      const stateWithAgent = (state: AgentStatusEntry['state']): AppState => {
        const store = createTestStore()
        seedStore(store, {
          worktreesByRepo: {
            repo1: [
              makeWorktree({ id: WT, repoId: 'repo1', path: '/shared/workspace', hostId: REMOTE })
            ]
          }
        })
        const agentStatus: AgentStatusEntry = {
          state,
          prompt: 'review',
          agentType: 'claude',
          paneKey: `worker:${leafId}`,
          connectionId,
          updatedAt: NOW,
          stateStartedAt: NOW,
          stateHistory: []
        }
        const surface = {
          type: 'terminal' as const,
          id: `worker::${leafId}`,
          title: 'worker',
          parentTabId: 'worker',
          leafId,
          isActive: true,
          status: 'ready' as const,
          terminal: 'term-worker',
          agentStatus
        }
        store.setState(
          applyWebSessionTabsSnapshot(
            store.getState(),
            makeSnapshot([surface], { worktree: WT }),
            'env-1',
            NOW
          )
        )
        expect(store.getState().tabsByWorktree[WT] ?? []).toEqual([])
        return store.getState()
      }
      for (const status of ['working', 'waiting'] as const) {
        const state = stateWithAgent(status)
        expect(() => assertWorkspaceCleanupAgentStopApproved(state, remote, undefined)).toThrow()
        expect(() =>
          assertWorkspaceCleanupAgentStopApproved(state, remote, {
            ...remote,
            blockers: ['live-agent']
          })
        ).not.toThrow()
      }
      expect([
        ...getWorkspaceCleanupAgentEvidence(stateWithAgent('done'), [remote]).values()
      ]).toEqual([{ finishedAgentCount: 1 }])
    }
  )

  it('never marks remote or paired-web terminals as idle when local inspection cannot observe them', async () => {
    const store = createTestStore()
    seedStore(store, {
      ptyIdsByTabId: {
        remote: [toRemoteRuntimePtyId('term-1', 'env-1')],
        idle: ['pty-idle'],
        busy: ['pty-busy']
      }
    } satisfies Partial<AppState>)

    expect(
      await probeTerminalLiveness(store.getState(), [{ id: 'remote', title: 'zsh' }], REMOTE)
    ).toBe('unknown')

    setWebClient(true)
    expect(
      await probeTerminalLiveness(store.getState(), [{ id: 'idle', title: 'zsh' }], LOCAL)
    ).toBe('unknown')

    setWebClient(undefined)
    mockApi.pty.getForegroundProcess.mockImplementation((id) =>
      Promise.resolve(id === 'pty-busy' ? 'node' : 'zsh')
    )
    mockApi.pty.hasChildProcesses.mockImplementation((id) => Promise.resolve(id === 'pty-busy'))
    expect(
      await probeTerminalLiveness(store.getState(), [{ id: 'idle', title: 'zsh' }], LOCAL)
    ).toBe('idle')
    expect(
      await probeTerminalLiveness(store.getState(), [{ id: 'busy', title: 'node' }], LOCAL)
    ).toBe('running')
  })

  it('isolates hostless local twins vs runtime: twins and fails closed on ambiguous active host', async () => {
    const store = createTestStore()
    const localCandidate = makeCandidate(LOCAL)
    const remoteCandidate = makeCandidate(REMOTE)
    const remotePty = toRemoteRuntimePtyId('term-9', 'env-1')
    const [bwLocal, pgLocal] = makeBrowser('bw-local', null)
    const [bwRemote, pgRemote] = makeBrowser('bw-remote', 'env-1')

    seedStore(store, {
      worktreesByRepo: {
        repo1: [
          makeWorktree({ id: WT, repoId: 'repo1', path: '/shared/workspace', hostId: undefined }),
          makeWorktree({ id: WT, repoId: 'repo1', path: '/shared/workspace', hostId: REMOTE })
        ]
      },
      activeWorktreeId: WT,
      activeWorkspaceExecutionHostId: LOCAL,
      openFiles: [
        makeFile('local-dirty', { isDirty: true }),
        makeFile('remote-clean', { runtimeEnvironmentId: 'env-1' })
      ],
      editorDrafts: { 'local-dirty': 'unsaved' },
      tabsByWorktree: {
        [WT]: [makeTab('t-local', 'node', 'pty-l'), makeTab('t-rem', 'zsh', remotePty)]
      },
      ptyIdsByTabId: { 't-local': ['pty-l'], 't-rem': [remotePty] },
      browserTabsByWorktree: { [WT]: [bwLocal, bwRemote] },
      browserPagesByWorkspace: { 'bw-local': [pgLocal], 'bw-remote': [pgRemote] },
      lastVisitedAtByWorktreeId: {
        [getWorktreeVisitKey(WT, LOCAL)]: NOW - 1_000,
        [getWorktreeVisitKey(WT, REMOTE)]: NOW - 1_000
      }
    } satisfies Partial<AppState>)

    mockApi.pty.hasChildProcesses.mockResolvedValue(true)
    mockApi.pty.getForegroundProcess.mockResolvedValue('node')
    store.getState().markWorkspaceCleanupCandidateViewed(localCandidate)
    expect(shouldPreserveCleanupInspection(localCandidate, store.getState())).toBe(true)
    expect(shouldPreserveCleanupInspection(remoteCandidate, store.getState())).toBe(false)

    const [loc, rem] = await enrichWorkspaceCleanupCandidates(
      [localCandidate, remoteCandidate],
      store.getState()
    )
    expect(loc.blockers).toEqual(
      expect.arrayContaining(['active-workspace', 'dirty-editor-buffer', 'running-terminal'])
    )
    expect(loc.blockers).not.toContain('terminal-liveness-unknown')
    expect(loc.blockers).not.toContain('recent-visible-context')
    expect(loc.localContext).toMatchObject({
      terminalTabCount: 1,
      cleanEditorTabCount: 0,
      browserTabCount: 1
    })

    expect(rem.blockers).toEqual(
      expect.arrayContaining(['terminal-liveness-unknown', 'recent-visible-context'])
    )
    expect(rem.blockers).not.toContain('active-workspace')
    expect(rem.blockers).not.toContain('dirty-editor-buffer')
    expect(rem.blockers).not.toContain('running-terminal')
    expect(rem.localContext).toMatchObject({
      terminalTabCount: 1,
      cleanEditorTabCount: 1,
      browserTabCount: 1
    })

    // Ambiguous active host across twins fails closed rather than dropping active-workspace.
    store.setState({ activeWorkspaceExecutionHostId: null })
    const [ambLoc, ambRem] = await enrichWorkspaceCleanupCandidates(
      [localCandidate, remoteCandidate],
      store.getState()
    )
    expect(ambLoc.blockers).toContain('active-workspace')
    expect(ambRem.blockers).toContain('active-workspace')

    // Slept remote tab retains tab.ptyId for host ownership while clearing ptyIdsByTabId to [].
    store.setState({ ptyIdsByTabId: { 't-local': ['pty-l'], 't-rem': [] } })
    const [, sleptRem] = await enrichWorkspaceCleanupCandidates(
      [localCandidate, remoteCandidate],
      store.getState()
    )
    expect(sleptRem.localContext.terminalTabCount).toBe(1)
    expect(sleptRem.blockers).not.toContain('terminal-liveness-unknown')
  })

  it('retains unstamped surfaces and client-rendered browser tabs on sole non-local hosts', async () => {
    const store = createTestStore()
    const [bwSsh, pgSsh] = makeBrowser('bw-ssh', null)
    seedStore(store, {
      worktreesByRepo: {
        repo1: [makeWorktree({ id: WT, repoId: 'repo1', path: '/shared/workspace', hostId: SSH })]
      },
      activeWorktreeId: WT,
      activeWorkspaceExecutionHostId: null,
      openFiles: [makeFile('ssh-dirty', { isDirty: true })],
      tabsByWorktree: { [WT]: [makeTab('t-ssh', 'zsh', 'bare-pty')] },
      ptyIdsByTabId: { 't-ssh': ['bare-pty'] },
      browserTabsByWorktree: { [WT]: [bwSsh] },
      browserPagesByWorkspace: { 'bw-ssh': [pgSsh] },
      lastVisitedAtByWorktreeId: { [getWorktreeVisitKey(WT, SSH)]: NOW - 1_000 }
    } satisfies Partial<AppState>)

    const [enriched] = await enrichWorkspaceCleanupCandidates(
      [makeCandidate(SSH)],
      store.getState()
    )
    expect(enriched.blockers).toEqual(
      expect.arrayContaining([
        'active-workspace',
        'dirty-editor-buffer',
        'terminal-liveness-unknown',
        'recent-visible-context'
      ])
    )
    expect(enriched.localContext).toMatchObject({ terminalTabCount: 1, browserTabCount: 1 })
  })

  // Why: "Delete anyway" is permanent, and two VMs of one project differ only by host; an id names neither.
  it('names the VM a row would delete from, also once its server is forgotten', async () => {
    const store = createTestStore()
    seedStore(store, {
      runtimeEnvironments: [
        {
          id: 'env-1',
          name: 'storefront VM 4f2a9c1e',
          createdAt: NOW,
          updatedAt: NOW,
          lastUsedAt: null,
          runtimeId: null,
          endpoints: [],
          preferredEndpointId: 'ws'
        }
      ]
    })
    const [listed] = await enrichWorkspaceCleanupCandidates(
      [makeCandidate(REMOTE)],
      store.getState()
    )
    expect(getWorkspaceCleanupCandidateAccessibleName(listed)).toBe(
      'shared on storefront VM 4f2a9c1e'
    )
    store.setState({ runtimeEnvironments: [] })
    const [deleted] = await enrichWorkspaceCleanupCandidates([listed], store.getState())
    expect(getWorkspaceCleanupCandidateAccessibleName(deleted)).toBe(
      'shared on storefront VM 4f2a9c1e'
    )
  })

  // Why: an SSH host and its managed server are one machine, and a rename is saved on only one of their ids.
  it('names both ids of a renamed machine alike, so a permanent delete never shows its old name', async () => {
    const store = createTestStore()
    seedStore(store, {
      sshTargetLabels: new Map([['devbox', 'old name']]),
      runtimeEnvironments: [
        {
          id: 'env-1',
          name: 'old name',
          createdAt: NOW,
          updatedAt: NOW,
          lastUsedAt: null,
          runtimeId: null,
          endpoints: [],
          preferredEndpointId: 'ws',
          orcadDeployment: {
            kind: 'ssh',
            sshTargetId: 'devbox',
            sshTargetGeneration: 1,
            localPort: 1,
            remotePort: 2
          }
        }
      ],
      settings: {
        ...getDefaultSettings('/home/test'),
        hostSettingOverrides: { [REMOTE]: { displayLabel: 'build box' } }
      }
    })
    const rows = await enrichWorkspaceCleanupCandidates(
      [makeCandidate(SSH), makeCandidate(REMOTE)],
      store.getState()
    )
    expect(rows.map((row) => getWorkspaceCleanupCandidateAccessibleName(row))).toEqual([
      'shared on build box',
      'shared on build box'
    ])
  })

  // Why: cleanup deletes the workspace, so text left unsaved in another window must block it like a local dirty tab.
  it('requires renewed cleanup approval for an unsaved editor in another window', async ({
    onTestFinished
  }) => {
    const store = createTestStore()
    seedStore(store, {
      worktreesByRepo: {
        repo1: [
          makeWorktree({ id: WT, repoId: 'repo1', hostId: LOCAL }),
          makeWorktree({ id: WT, repoId: 'repo1', hostId: REMOTE })
        ]
      }
    })
    let isDirty = false
    // Main lists a workspace another window shows whole only when the caller names it.
    const listOtherWindowTabs = vi.fn(
      async (alsoIn: readonly WindowWorkspaceRef[] = []): Promise<OtherWindowTabOverview[]> =>
        alsoIn.some((ref) => ref.hostId === LOCAL && ref.workspaceKey === WT)
          ? [
              {
                windowKey: 'editor-window',
                isWindowOpen: true,
                hostId: LOCAL,
                workspaceKey: WT,
                tabId: 'notes-tab',
                entityId: 'notes-file',
                groupId: 'notes-group',
                contentType: 'editor',
                title: 'notes.md',
                isDirty,
                createdAt: NOW
              }
            ]
          : []
    )
    vi.stubGlobal('window', { api: { ...mockApi, ownership: { listOtherWindowTabs } } })
    onTestFinished(() => {
      vi.unstubAllGlobals()
    })

    const state = store.getState()
    const candidates = [makeCandidate(LOCAL), makeCandidate(REMOTE)]
    const cache = new Map<string, WorkspaceCleanupEnrichmentCacheEntry>()
    const refresh = () =>
      enrichWorkspaceCleanupCandidatesWithCache(candidates, state, cache, {
        localStateUnchanged: true
      })
    const [approved] = await refresh()
    expect(getWorkspaceCleanupGroup(approved)).toBe('nothing-local')

    isDirty = true
    const dirtyCandidates = await refresh()
    const rescanned = await enrichWorkspaceCleanupCandidates(candidates, state, {
      applyDismissals: false
    })
    const byIdentity = new Map(
      rescanned.map((candidate) => [getWorkspaceCleanupCandidateIdentity(candidate), candidate])
    )
    const preflight = evaluateWorkspaceCleanupPreflight(
      {
        kind: 'target',
        worktreeId: WT,
        displayName: approved.displayName,
        executionHostId: LOCAL,
        approvedCandidate: approved
      },
      byIdentity,
      new Map([[WT, new Set(byIdentity.keys())]])
    )
    expect({
      blockers: dirtyCandidates.map((candidate) => candidate.blockers),
      presets: buildWorkspaceCleanupPickRows(dirtyCandidates, NOW).map((row) => [...row.presets]),
      groups: dirtyCandidates.map(getWorkspaceCleanupGroup),
      preflight: preflight.ok ? 'allowed' : preflight.failure.reasonCode
    }).toEqual({
      blockers: [['dirty-editor-buffer'], []],
      presets: [
        ['all', 'changed', 'idle'],
        ['all', 'clean', 'idle']
      ],
      groups: ['local-files', 'nothing-local'],
      preflight: 'changed-since-confirmation'
    })

    isDirty = false
    const [saved] = await refresh()
    expect(saved.blockers).toEqual([])
    expect(getWorkspaceCleanupGroup(saved)).toBe('nothing-local')

    listOtherWindowTabs.mockRejectedValue(new Error('Window overview unavailable'))
    await expect(refresh()).rejects.toThrow('Window overview unavailable')
    await expect(enrichWorkspaceCleanupCandidates(candidates, state)).rejects.toThrow(
      'Window overview unavailable'
    )
  })

  it('allows forget-local only for direct desktop SSH rows, rejecting runtime:, hub-proxied, ephemeral, and web rows', () => {
    const store = createTestStore()
    const directSsh = makeCandidate(SSH, { blockers: ['ssh-disconnected'] })
    const offlineRuntime = makeCandidate(REMOTE, { blockers: ['ssh-disconnected'] })
    const ephemeralSsh = makeCandidate('ssh:runtime-ssh-ephemeral-1', {
      blockers: ['ssh-disconnected']
    })

    expect(canForgetWorkspaceCleanupCandidateLocally(directSsh, store.getState())).toBe(true)
    expect(canForgetWorkspaceCleanupCandidateLocally(offlineRuntime, store.getState())).toBe(false)
    expect(canForgetWorkspaceCleanupCandidateLocally(ephemeralSsh, store.getState())).toBe(false)

    // Hub-proxied SSH row routes through a paired server, so local forget must be disabled.
    seedStore(store, {
      worktreesByRepo: {
        repo1: [
          makeWorktree({
            id: WT,
            repoId: 'repo1',
            path: '/shared/workspace',
            hostId: SSH,
            runtimeOwnerEnvironmentId: 'env-1'
          })
        ]
      }
    } satisfies Partial<AppState>)
    expect(canForgetWorkspaceCleanupCandidateLocally(directSsh, store.getState())).toBe(false)

    setWebClient(true)
    expect(canForgetWorkspaceCleanupCandidateLocally(directSsh)).toBe(false)
  })
})
