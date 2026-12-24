// session.tabs.move must refuse ungrouped, unlisted, or out-of-group tabs instead of answering { moved: true }.
import { describe, expect, it } from 'vitest'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { RuntimeNotifier } from '../../client/events/runtime-notifier-contract'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'

const WORKTREE = 'repo-1::/wt/app'
const LEAF_1 = '11111111-1111-4111-8111-111111111111'
const LEAF_2 = '22222222-2222-4222-8222-222222222222'

async function createRuntime(
  tabGroups: RuntimeMobileSessionTabsSnapshot['tabGroups'],
  withNotifier = false
): Promise<OrcaRuntimeService> {
  const repo: Repo = { id: 'repo-1', path: '/wt', displayName: 'wt', badgeColor: '', addedAt: 0 }
  const runtime = new OrcaRuntimeService(
    partialRuntimeStore({
      getProjects: () => [],
      getRepo: (id) => (id === repo.id ? repo : undefined),
      getRepos: () => [repo]
    })
  )
  if (withNotifier) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: moveMobileSessionTab reads only moveSessionTab.
    runtime.setNotifier({ moveSessionTab: () => {} } as unknown as RuntimeNotifier)
  }
  runtime.attachWindow(1)
  await runtime.syncWindowGraph(1, {
    tabs: [
      { tabId: 'term-1', worktreeId: WORKTREE, title: 'zsh', activeLeafId: LEAF_1, layout: null },
      { tabId: 'term-2', worktreeId: WORKTREE, title: 'zsh', activeLeafId: LEAF_2, layout: null }
    ],
    leaves: [
      {
        tabId: 'term-1',
        worktreeId: WORKTREE,
        leafId: LEAF_1,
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
    mobileSessionTabs: [
      {
        worktree: WORKTREE,
        publicationEpoch: 'headless:1',
        snapshotVersion: 1,
        activeGroupId: 'group-1',
        activeTabId: `term-1::${LEAF_1}`,
        activeTabType: 'terminal',
        tabGroups,
        tabs: [
          {
            type: 'terminal',
            id: `term-1::${LEAF_1}`,
            parentTabId: 'term-1',
            leafId: LEAF_1,
            ptyId: 'pty-1',
            title: 'zsh',
            isActive: true
          },
          {
            type: 'terminal',
            id: `term-2::${LEAF_2}`,
            parentTabId: 'term-2',
            leafId: LEAF_2,
            ptyId: 'pty-2',
            title: 'zsh',
            isActive: false
          },
          {
            type: 'browser',
            id: 'browser-1',
            title: 'Docs',
            browserWorkspaceId: 'browser-1',
            browserPageId: 'page-1',
            url: 'https://example.com/',
            loading: false,
            canGoBack: false,
            canGoForward: false,
            isActive: false
          }
        ]
      }
    ]
  })
  return runtime
}

describe('session.tabs.move ungrouped and out-of-group refusal', () => {
  it('refuses ungrouped or unlisted browser moves across split, move-to-group, reorder, and window notifier paths', async () => {
    const ungrouped = [{ id: 'group-1', activeTabId: 'term-1', tabOrder: ['term-1', 'term-2'] }]
    const inRawGroup = [
      { id: 'group-1', activeTabId: 'term-1', tabOrder: ['term-1', 'term-2', 'browser-1'] }
    ]

    const headless = await createRuntime(ungrouped)
    await expect(
      headless.moveMobileSessionTab(`id:${WORKTREE}`, {
        kind: 'split',
        tabId: 'browser-1',
        targetGroupId: 'group-1',
        splitDirection: 'right'
      })
    ).rejects.toThrow('tab_not_found')
    await expect(
      headless.moveMobileSessionTab(`id:${WORKTREE}`, {
        kind: 'move-to-group',
        tabId: 'browser-1',
        targetGroupId: 'group-1'
      })
    ).rejects.toThrow('tab_not_found')
    await expect(
      headless.moveMobileSessionTab(`id:${WORKTREE}`, {
        kind: 'reorder',
        tabId: 'browser-1',
        targetGroupId: 'group-1',
        tabOrder: ['term-2', 'term-1']
      })
    ).rejects.toThrow('tab_not_found')
    expect(headless.mobileSessionTabsByWorktree.get(WORKTREE)?.tabGroups).toEqual([
      { id: 'group-1', activeTabId: 'term-1', tabOrder: ['term-1', 'term-2'] }
    ])

    const unlisted = await createRuntime(inRawGroup)
    await expect(
      unlisted.moveMobileSessionTab(`id:${WORKTREE}`, {
        kind: 'split',
        tabId: 'browser-1',
        targetGroupId: 'group-1',
        splitDirection: 'right'
      })
    ).rejects.toThrow('tab_not_found')
    expect(unlisted.mobileSessionTabsByWorktree.get(WORKTREE)?.tabGroups).toEqual([
      { id: 'group-1', activeTabId: 'term-1', tabOrder: ['term-1', 'term-2', 'browser-1'] }
    ])

    const windowed = await createRuntime(ungrouped, true)
    await expect(
      windowed.moveMobileSessionTab(`id:${WORKTREE}`, {
        kind: 'split',
        tabId: 'browser-1',
        targetGroupId: 'group-1',
        splitDirection: 'right'
      })
    ).rejects.toThrow('tab_not_found')
  })

  it('refuses headless reorder when the addressed tab belongs to another group', async () => {
    const runtime = await createRuntime([
      { id: 'group-1', activeTabId: 'term-1', tabOrder: ['term-1'] },
      { id: 'group-2', activeTabId: 'term-2', tabOrder: ['term-2'] }
    ])

    await expect(
      runtime.moveMobileSessionTab(`id:${WORKTREE}`, {
        kind: 'reorder',
        tabId: 'term-1',
        targetGroupId: 'group-2',
        tabOrder: ['term-2']
      })
    ).rejects.toThrow('invalid_tab_order')
    expect(runtime.mobileSessionTabsByWorktree.get(WORKTREE)?.tabGroups).toEqual([
      { id: 'group-1', activeTabId: 'term-1', tabOrder: ['term-1'] },
      { id: 'group-2', activeTabId: 'term-2', tabOrder: ['term-2'] }
    ])
  })
})
