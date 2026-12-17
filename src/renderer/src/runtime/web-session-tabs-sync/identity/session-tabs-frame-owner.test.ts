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
    useAppStore.setState({ repos: [], worktreesByRepo: {} })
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

  it("still applies the machine's frames for its own workspaces", () => {
    const next = applyFreshWebSessionTabsSnapshots(
      makeState(),
      [frame(MACHINE_WT, [browserTab('machine-page')], 1)],
      MACHINE,
      NOW
    )
    expect(pagesOf(next, MACHINE_WT)).toEqual(['machine-page'])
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
