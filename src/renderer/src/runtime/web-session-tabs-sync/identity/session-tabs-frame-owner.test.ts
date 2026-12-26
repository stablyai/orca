// QA: a Mac mirrors a paired Windows machine's WSL host workspace. The machine's own stream also
// publishes that worktree (its window mirrors it, without terminals), and applied per worktree that
// copy erased the owner's terminal and browser tabs on the Mac.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import type { RuntimeMobileSessionTabsResult } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { toRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { applyFreshWebSessionTabsSnapshots } from '../snapshots/snapshot-api'
import { hasMaterializedWebRuntimeBrowserPage } from '../../browser/creation/web-runtime-browser-materialization'
import {
  LEAF_ID,
  NOW,
  makeSnapshot,
  makeState,
  resetWebSessionTabsSyncTestState
} from '../testing/web-session-tabs-sync.test-fixture'
import { resetSessionTabsFrameOwnerLogForTests } from './session-tabs-frame-owner'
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
    useAppStore.setState({
      repos: [],
      worktreesByRepo: {},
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
})
