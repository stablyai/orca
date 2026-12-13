// A headless move of a row no tab group lists (a desktop-drawn browser tab) must be refused,
// not answered { moved: true } while nothing moves.
import { describe, expect, it } from 'vitest'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { Repo } from '../../../../shared/repository/repo-types'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'

const WORKTREE = 'repo-1::/wt/app'
const LEAF = '11111111-1111-4111-8111-111111111111'
const LEAF_2 = '22222222-2222-4222-8222-222222222222'

async function createRuntime(): Promise<OrcaRuntimeService> {
  const repo: Repo = { id: 'repo-1', path: '/wt', displayName: 'wt', badgeColor: '', addedAt: 0 }
  const runtime = new OrcaRuntimeService(
    partialRuntimeStore({
      getRepo: (id) => (id === repo.id ? repo : undefined),
      getRepos: () => [repo]
    })
  )
  runtime.attachWindow(1)
  const terminal = (tabId: string, leafId: string, ptyId: string, isActive: boolean) => ({
    type: 'terminal' as const,
    id: `${tabId}::${leafId}`,
    parentTabId: tabId,
    leafId,
    ptyId,
    title: 'zsh',
    isActive
  })
  const snapshot: RuntimeMobileSessionTabsSnapshot = {
    worktree: WORKTREE,
    publicationEpoch: 'renderer-1',
    snapshotVersion: 1,
    activeGroupId: 'group-1',
    activeTabId: `term-1::${LEAF}`,
    activeTabType: 'terminal',
    // The browser row is listed in tabs but in no group, as a desktop-drawn browser tab is.
    tabGroups: [{ id: 'group-1', activeTabId: 'term-1', tabOrder: ['term-1', 'term-2'] }],
    tabs: [
      terminal('term-1', LEAF, 'pty-1', true),
      terminal('term-2', LEAF_2, 'pty-2', false),
      {
        type: 'browser',
        id: 'browser-1',
        title: 'Docs',
        browserWorkspaceId: 'bws-1',
        browserPageId: 'page-1',
        url: 'https://example.com/',
        loading: false,
        canGoBack: false,
        canGoForward: false,
        isActive: false
      }
    ]
  }
  await runtime.syncWindowGraph(1, {
    tabs: [
      { tabId: 'term-1', worktreeId: WORKTREE, title: 'zsh', activeLeafId: LEAF, layout: null },
      { tabId: 'term-2', worktreeId: WORKTREE, title: 'zsh', activeLeafId: LEAF_2, layout: null }
    ],
    leaves: [
      {
        tabId: 'term-1',
        worktreeId: WORKTREE,
        leafId: LEAF,
        paneRuntimeId: 1,
        ptyId: 'pty-1',
        paneTitle: 'zsh'
      },
      {
        tabId: 'term-2',
        worktreeId: WORKTREE,
        leafId: LEAF_2,
        paneRuntimeId: 2,
        ptyId: 'pty-2',
        paneTitle: 'zsh'
      }
    ],
    mobileSessionTabs: [snapshot]
  })
  return runtime
}

const groups = (runtime: OrcaRuntimeService) =>
  runtime.mobileSessionTabsByWorktree.get(WORKTREE)?.tabGroups

describe('headless move of a tab no group lists', () => {
  it('refuses a split instead of reporting it moved', async () => {
    const runtime = await createRuntime()
    const before = groups(runtime)

    await expect(
      runtime.moveMobileSessionTab(`id:${WORKTREE}`, {
        kind: 'split',
        tabId: 'browser-1',
        targetGroupId: 'group-1',
        splitDirection: 'right'
      })
    ).rejects.toThrow('tab_not_found')
    expect(groups(runtime)).toEqual(before)
  })

  it('refuses a move to a group instead of reporting it moved', async () => {
    const runtime = await createRuntime()

    await expect(
      runtime.moveMobileSessionTab(`id:${WORKTREE}`, {
        kind: 'move-to-group',
        tabId: 'browser-1',
        targetGroupId: 'group-1'
      })
    ).rejects.toThrow('tab_not_found')
  })

  it('still splits a tab its group lists', async () => {
    const runtime = await createRuntime()

    await expect(
      runtime.moveMobileSessionTab(`id:${WORKTREE}`, {
        kind: 'split',
        tabId: 'term-2',
        targetGroupId: 'group-1',
        splitDirection: 'right'
      })
    ).resolves.toEqual({ moved: true })
    expect(groups(runtime)?.map((group) => group.tabOrder)).toEqual([['term-1'], ['term-2']])
  })
})
