// QA: a Mac mirrors a paired Windows machine's WSL host workspace. The machine's own stream also
// publishes that worktree (its window mirrors it, without terminals), and applied per worktree that
// copy erased the owner's terminal and browser tabs on the Mac.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import type { RuntimeMobileSessionTabsResult } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { BROWSER_SCREENCAST_RUNTIME_CAPABILITY } from '../../../../../shared/browser/runtime/browser-runtime-capabilities'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { toRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { setRelayedWslHosts } from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import {
  assertRuntimeManagedBrowserCreationAvailable,
  getWorkspaceClientCreationActionPolicy,
  resolveClientCreationActionPolicy
} from '@/lib/workspace/creation/surface-policy/client-creation-action-policy'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import type { RuntimeEnvironmentStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { applyFreshWebSessionTabsSnapshots } from '../snapshots/snapshot-api'
import { hasMaterializedWebRuntimeBrowserPage } from '../../browser/creation/web-runtime-browser-materialization'
import {
  LEAF_ID,
  NOW,
  makeSnapshot,
  makeState,
  resetWebSessionTabsSyncTestState
} from '../testing/web-session-tabs-sync.test-fixture'
import {
  resetSessionTabsFrameOwnerLogForTests,
  resolveSessionTabsFrameOwnerConflict
} from './session-tabs-frame-owner'
import { environment } from '@/components/sidebar/worktree-list/listing/host-status-test-fixtures'
import type { WebSessionTabsSyncState } from '../state'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'

const MACHINE = '6847da7c-1d2e-4f50-9a61-0c3b5e7d8f90'
// The id exactly as minted for a distro, with its `:` encoded.
const RELAYED = toRelayedWslHostEnvironmentId({
  pairedEnvironmentId: MACHINE,
  hostEnvironmentId: 'wsl:orca-qa-bots1'
})
const WSL_REPO = '03866b18-2c4e-4a8b-9f1d-6e5a7b3c2d10'
const WSL_WT = `${WSL_REPO}::/home/qa/src/projW`
const MACHINE_REPO = 'windows-repo'
const MACHINE_WT = `${MACHINE_REPO}::C:/src/projQ`
const SSH_HOST = 'ssh-host-server'
const SSH_WT = 'ssh-repo::/home/qa/src/projS'

function ownedBy(repoId: string, worktreeId: string, environmentId: string) {
  return makeWorktree({ id: worktreeId, repoId, hostId: toRuntimeExecutionHostId(environmentId) })
}

// A row's own host outranks its repo's, so rows alone name each workspace's owner.
function setOwners(...worktrees: ReturnType<typeof ownedBy>[]): void {
  useAppStore.setState({
    repos: [],
    worktreesByRepo: Object.fromEntries(worktrees.map((worktree) => [worktree.repoId, [worktree]]))
  })
}

const browserTab = (id: string): RuntimeMobileSessionTabsResult['tabs'][number] => ({
  type: 'browser',
  id,
  title: id,
  browserWorkspaceId: id,
  browserPageId: id,
  url: 'https://example.com',
  loading: false,
  canGoBack: false,
  canGoForward: false,
  isActive: true
})

function frame(
  worktree: string,
  tabs: RuntimeMobileSessionTabsResult['tabs'],
  version: number
): RuntimeMobileSessionTabsResult {
  return makeSnapshot(tabs, {
    worktree,
    snapshotVersion: version,
    activeTabType: 'browser',
    activeTabId: tabs[0]?.id ?? null
  })
}

const pagesOf = (state: Partial<WebSessionTabsSyncState>, worktree: string) =>
  (state.browserTabsByWorktree?.[worktree] ?? []).map((tab) => tab.id)

describe('session tab frames from a workspace’s non-owner', () => {
  beforeEach(() => {
    resetWebSessionTabsSyncTestState()
    resetSessionTabsFrameOwnerLogForTests()
    setOwners(ownedBy(WSL_REPO, WSL_WT, RELAYED), ownedBy(MACHINE_REPO, MACHINE_WT, MACHINE))
  })
  afterEach(() => {
    vi.restoreAllMocks()
    setRelayedWslHosts([])
    useAppStore.setState({
      repos: [],
      worktreesByRepo: {},
      runtimeEnvironments: [],
      activeWorktreeId: null,
      activeWorkspaceExecutionHostId: null
    })
  })

  it("keeps the WSL host's rows when its paired machine publishes a partial copy", () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    // The owner's own frame, under the real relayed id, applies.
    const owned = {
      ...makeState(),
      ...applyFreshWebSessionTabsSnapshots(
        makeState(),
        [frame(WSL_WT, [browserTab('wsl-page')], 1)],
        RELAYED,
        NOW
      )
    }
    expect(pagesOf(owned, WSL_WT)).toEqual(['wsl-page'])

    // The machine's copy, empty or not, and its retraction leave them alone.
    for (const copy of [
      frame(WSL_WT, [], 1),
      frame(WSL_WT, [browserTab('machine-copy')], 2),
      Object.assign(frame(WSL_WT, [], 3), { removed: true })
    ]) {
      expect(applyFreshWebSessionTabsSnapshots(owned, [copy], MACHINE, NOW)).toBe(owned)
    }
    // So a create on the WSL host still counts as landed on this client, rather than being
    // judged failed and unwound ("could not recover the failed browser creation").
    expect(hasMaterializedWebRuntimeBrowserPage(owned, RELAYED, WSL_WT, 'wsl-page')).toBe(true)
    // One line per pair, however many frames it skips.
    expect(info).toHaveBeenCalledTimes(1)
    expect(String(info.mock.calls[0]![0])).toContain(`owned by ${RELAYED}`)
  })

  // #77165: only the paired desktop knows its own page in a shared SSH host's workspace.
  it("shows a paired desktop's page beside the SSH host's rows, and writes only that page", () => {
    setOwners(ownedBy('ssh-repo', SSH_WT, SSH_HOST))
    let state = makeState()
    const receive = (environmentId: string, snapshot: RuntimeMobileSessionTabsResult) => {
      state = {
        ...state,
        ...applyFreshWebSessionTabsSnapshots(state, [snapshot], environmentId, NOW)
      }
    }
    const shell = (parentTabId: string) => ({
      type: 'terminal' as const,
      id: `${parentTabId}::${LEAF_ID}`,
      parentTabId,
      leafId: LEAF_ID,
      title: parentTabId,
      isActive: true,
      status: 'pending-handle' as const,
      terminal: null
    })
    const terminalIds = () => (state.tabsByWorktree[SSH_WT] ?? []).map((tab) => tab.id)
    receive(SSH_HOST, frame(SSH_WT, [shell('shell')], 1))
    // As a server's layout frames leave it: a terminal with no handle and no mirror record.
    resetWebSessionTabsSyncTestState()
    const layout = state.layoutByWorktree[SSH_WT]

    receive(MACHINE, {
      ...frame(SSH_WT, [browserTab('desktop-page'), shell('desktop-shell')], 1),
      navigationIntent: 'follow',
      tabGroups: [{ id: 'desktop-group', activeTabId: null, tabOrder: ['desktop-page'] }],
      tabGroupLayout: { type: 'leaf', groupId: 'desktop-group' }
    })
    expect(pagesOf(state, SSH_WT)).toEqual(['desktop-page'])
    expect(state.remoteBrowserPageHandlesByPageId['desktop-page']?.environmentId).toBe(MACHINE)
    expect(terminalIds()).toEqual(['web-terminal-shell'])
    expect(state.layoutByWorktree[SSH_WT]).toEqual(layout)
    expect(state.activeTabTypeByWorktree[SSH_WT]).toBe('terminal')

    receive(MACHINE, Object.assign(frame(SSH_WT, [], 2), { removed: true }))
    expect(pagesOf(state, SSH_WT)).toEqual([])
    expect(terminalIds()).toEqual(['web-terminal-shell'])
  })

  // One server paired twice, or a second machine with the same project: each lists its own copy.
  it('takes no page of the copy that is not selected', () => {
    const copies = [SSH_HOST, MACHINE].map((host) => ownedBy('ssh-repo', SSH_WT, host))
    const selection = {
      activeWorktreeId: SSH_WT,
      activeWorkspaceExecutionHostId: toRuntimeExecutionHostId(SSH_HOST)
    }
    useAppStore.setState({ repos: [], worktreesByRepo: { 'ssh-repo': copies }, ...selection })
    const shown = { ...makeState(), ...selection }
    const other = applyFreshWebSessionTabsSnapshots(
      shown,
      [frame(SSH_WT, [browserTab('other-copy')], 1)],
      MACHINE,
      NOW
    )
    expect(other).toBe(shown)
    expect(
      pagesOf(
        applyFreshWebSessionTabsSnapshots(
          shown,
          [frame(SSH_WT, [browserTab('selected-copy')], 1)],
          SSH_HOST,
          NOW
        ),
        SSH_WT
      )
    ).toEqual(['selected-copy'])
  })

  it('drops a page drawn before its desktop listed its own copy once that desktop closes it', () => {
    const selection = {
      activeWorktreeId: SSH_WT,
      activeWorkspaceExecutionHostId: toRuntimeExecutionHostId(SSH_HOST)
    }
    const listedBy = (...hosts: string[]) => ({
      'ssh-repo': hosts.map((host) => ownedBy('ssh-repo', SSH_WT, host))
    })
    useAppStore.setState({ repos: [], worktreesByRepo: listedBy(SSH_HOST), ...selection })
    let state: WebSessionTabsSyncState = { ...makeState(), ...selection }
    const receive = (environmentId: string, pages: string[], version: number) => {
      state = {
        ...state,
        ...applyFreshWebSessionTabsSnapshots(
          state,
          [frame(SSH_WT, pages.map(browserTab), version)],
          environmentId,
          NOW
        )
      }
      const { browserTabsByWorktree, browserPagesByWorkspace, remoteBrowserPageHandlesByPageId } =
        state
      useAppStore.setState({
        browserTabsByWorktree,
        browserPagesByWorkspace,
        remoteBrowserPageHandlesByPageId
      })
      return pagesOf(state, SSH_WT)
    }
    expect(receive(MACHINE, ['early-page'], 1)).toEqual(['early-page'])

    useAppStore.setState({ worktreesByRepo: listedBy(SSH_HOST, MACHINE) })
    expect(receive(MACHINE, ['early-page', 'other-copy'], 2)).toEqual(['early-page'])
    expect(receive(SSH_HOST, [], 1)).toEqual(['early-page'])
    expect(receive(MACHINE, ['other-copy'], 3)).toEqual([])
    expect(receive(MACHINE, ['other-copy'], 4)).toEqual([])
  })

  it('takes the new owner’s first frame once a workspace moves hosts, and applies when no owner is known', () => {
    setOwners(ownedBy(WSL_REPO, WSL_WT, MACHINE))
    expect(
      pagesOf(
        applyFreshWebSessionTabsSnapshots(
          makeState(),
          [frame(WSL_WT, [browserTab('moved')], 1)],
          MACHINE,
          NOW
        ),
        WSL_WT
      )
    ).toEqual(['moved'])

    resetWebSessionTabsSyncTestState()
    useAppStore.setState({ repos: [], worktreesByRepo: {} })
    expect(
      pagesOf(
        applyFreshWebSessionTabsSnapshots(
          makeState(),
          [frame(WSL_WT, [browserTab('unknown-owner')], 1)],
          MACHINE,
          NOW
        ),
        WSL_WT
      )
    ).toEqual(['unknown-owner'])
  })

  it('keeps local workspace tabs when a paired server publishes the same worktree id', () => {
    const localRepo = 'shared-repo'
    const localWt = `${localRepo}::/Users/alice/repo`
    // Seed a real row before local ownership is known, then mark the workspace local.
    useAppStore.setState({ repos: [], worktreesByRepo: {} })
    const localState = {
      ...makeState(),
      ...applyFreshWebSessionTabsSnapshots(
        makeState(),
        [frame(localWt, [browserTab('local-page')], 1)],
        MACHINE,
        NOW
      )
    }
    expect(pagesOf(localState, localWt)).toEqual(['local-page'])
    resetWebSessionTabsSyncTestState()
    useAppStore.setState({
      repos: [],
      worktreesByRepo: {
        [localRepo]: [makeWorktree({ id: localWt, repoId: localRepo, hostId: 'local' })]
      }
    })

    for (const copy of [
      frame(localWt, [browserTab('remote-copy')], 1),
      Object.assign(frame(localWt, [], 2), { removed: true })
    ]) {
      expect(applyFreshWebSessionTabsSnapshots(localState, [copy], MACHINE, NOW)).toBe(localState)
    }
    expect(pagesOf(localState, localWt)).toEqual(['local-page'])
  })

  it('blocks paired server frames for a local/remote host twin regardless of active host selection', () => {
    const twinRepo = 'twin-repo'
    const twinWt = `${twinRepo}::/Users/alice/repo`
    const twinWorktrees = [
      makeWorktree({ id: twinWt, repoId: twinRepo, hostId: 'local' }),
      makeWorktree({
        id: twinWt,
        repoId: twinRepo,
        hostId: toRuntimeExecutionHostId(MACHINE)
      })
    ]
    const baseState = makeState()
    for (const selection of [
      { activeWorktreeId: null, activeWorkspaceExecutionHostId: null },
      { activeWorktreeId: twinWt, activeWorkspaceExecutionHostId: 'local' as const },
      {
        activeWorktreeId: twinWt,
        activeWorkspaceExecutionHostId: toRuntimeExecutionHostId(MACHINE)
      }
    ]) {
      useAppStore.setState({
        repos: [],
        worktreesByRepo: { [twinRepo]: twinWorktrees },
        ...selection
      })
      expect(
        applyFreshWebSessionTabsSnapshots(
          baseState,
          [frame(twinWt, [browserTab('remote-twin-tab')], 1)],
          MACHINE,
          NOW
        )
      ).toBe(baseState)
    }
  })

  it('refuses paired-runtime managed-browser creation for a selected host twin before any RPC', () => {
    const twinRepo = 'twin-repo'
    const twinWt = `${twinRepo}::/Users/alice/repo`
    const status = {
      ...createCompatibleRuntimeStatusResponse(MACHINE).result,
      capabilities: [BROWSER_SCREENCAST_RUNTIME_CAPABILITY]
    }
    const statuses = new Map<string, RuntimeEnvironmentStatus>([
      [MACHINE, { status, checkedAt: NOW }]
    ])
    useAppStore.setState({
      repos: [],
      worktreesByRepo: {
        [MACHINE_REPO]: [ownedBy(MACHINE_REPO, MACHINE_WT, MACHINE)],
        [twinRepo]: [
          makeWorktree({ id: twinWt, repoId: twinRepo, hostId: 'local' }),
          makeWorktree({
            id: twinWt,
            repoId: twinRepo,
            hostId: toRuntimeExecutionHostId(MACHINE)
          })
        ]
      },
      activeWorktreeId: twinWt,
      activeWorkspaceExecutionHostId: toRuntimeExecutionHostId(MACHINE)
    })

    const state = useAppStore.getState()
    expect(
      getWorkspaceClientCreationActionPolicy(state, MACHINE_WT, statuses)['managed-browser']
    ).toEqual({
      state: 'enabled',
      provider: 'paired-runtime'
    })
    expect(
      getWorkspaceClientCreationActionPolicy(state, twinWt, statuses)['managed-browser']
    ).toEqual({
      state: 'enabled',
      provider: 'local-client'
    })
    expect(() => assertRuntimeManagedBrowserCreationAvailable(state, MACHINE, twinWt)).toThrow(
      expect.objectContaining({
        code: 'browser_owner_unavailable',
        message: expect.stringMatching(/owned by another runtime/i)
      })
    )
    expect(
      resolveClientCreationActionPolicy({
        surface: 'paired-web',
        runtimeStatus: status,
        canProjectPairedRuntimeBrowser: false
      })['managed-browser']
    ).toEqual({
      state: 'hidden',
      reason: expect.stringMatching(/owned by another runtime/i)
    })
  })

  it('allows verified same-process direct/relayed WSL pairs while still blocking extra or mismatched hosts', () => {
    const INSTALLATION = '11111111-2222-4333-8444-555555555555'
    const DIRECT = 'direct-wsl'
    const OTHER = 'other-host'
    const dualWt = `${WSL_REPO}::/home/qa/src/dual`
    const baseDirectStatus = createCompatibleRuntimeStatusResponse(DIRECT).result
    const makeStatuses = (installationId: string, runtimeId: string) => {
      const nextStatus = {
        ...baseDirectStatus,
        runtimeId,
        hostDescriptor: { ...baseDirectStatus.hostDescriptor!, installationId }
      }
      return new Map<string, RuntimeEnvironmentStatus>([
        [
          DIRECT,
          {
            checkedAt: NOW,
            status: nextStatus,
            snapshot: {
              environmentId: DIRECT,
              pairingRevision: 1,
              sequence: 1,
              checkedAt: NOW,
              status: nextStatus,
              verification: 'verified',
              transport: 'ready'
            }
          }
        ]
      ])
    }
    const setDualOwners = (extraRows: ReturnType<typeof makeWorktree>[] = []) => {
      useAppStore.setState({
        repos: [],
        runtimeEnvironments: [environment(MACHINE), environment(DIRECT)],
        worktreesByRepo: {
          [WSL_REPO]: [
            ownedBy(WSL_REPO, dualWt, RELAYED),
            ownedBy(WSL_REPO, dualWt, DIRECT),
            ...extraRows
          ]
        }
      })
    }

    setRelayedWslHosts([
      {
        environmentId: RELAYED,
        pairedEnvironmentId: MACHINE,
        pairedName: 'Windows PC',
        label: 'Ubuntu',
        distro: 'Ubuntu',
        relay: 'ready',
        installationId: INSTALLATION,
        runtimeId: 'rt-wsl'
      }
    ])
    const matchedStatuses = makeStatuses(INSTALLATION, 'rt-wsl')

    // Verified same-process direct + relayed pair: both routes pass, unrelated host still blocked.
    setDualOwners()
    expect(
      resolveSessionTabsFrameOwnerConflict(useAppStore.getState(), DIRECT, dualWt, matchedStatuses)
    ).toBeNull()
    expect(
      resolveSessionTabsFrameOwnerConflict(useAppStore.getState(), RELAYED, dualWt, matchedStatuses)
    ).toBeNull()
    expect(
      resolveSessionTabsFrameOwnerConflict(useAppStore.getState(), OTHER, dualWt, matchedStatuses)
    ).toEqual({ kind: 'ambiguous' })

    // Same-process WSL pair + extra distinct runtime host: still blocked.
    setDualOwners([ownedBy(WSL_REPO, dualWt, OTHER)])
    expect(
      resolveSessionTabsFrameOwnerConflict(useAppStore.getState(), DIRECT, dualWt, matchedStatuses)
    ).toEqual({ kind: 'ambiguous' })
    expect(
      resolveSessionTabsFrameOwnerConflict(useAppStore.getState(), RELAYED, dualWt, matchedStatuses)
    ).toEqual({ kind: 'ambiguous' })

    // Same-process WSL pair + local claim: still blocked.
    setDualOwners([makeWorktree({ id: dualWt, repoId: WSL_REPO, hostId: 'local' })])
    expect(
      resolveSessionTabsFrameOwnerConflict(useAppStore.getState(), DIRECT, dualWt, matchedStatuses)
    ).toEqual({ kind: 'ambiguous' })
    expect(
      resolveSessionTabsFrameOwnerConflict(useAppStore.getState(), RELAYED, dualWt, matchedStatuses)
    ).toEqual({ kind: 'ambiguous' })

    // Mismatched installationId or runtimeId twin pair: still blocked.
    setDualOwners()
    const wrongInstallation = makeStatuses('99999999-2222-4333-8444-555555555555', 'rt-wsl')
    const wrongRuntime = makeStatuses(INSTALLATION, 'rt-other')
    for (const badStatuses of [wrongInstallation, wrongRuntime]) {
      expect(
        resolveSessionTabsFrameOwnerConflict(useAppStore.getState(), DIRECT, dualWt, badStatuses)
      ).toEqual({ kind: 'ambiguous' })
      expect(
        resolveSessionTabsFrameOwnerConflict(useAppStore.getState(), RELAYED, dualWt, badStatuses)
      ).toEqual({ kind: 'ambiguous' })
    }
  })
})
