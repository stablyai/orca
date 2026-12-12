import { afterEach, describe, expect, it } from 'vitest'
import { createTestStore, seedStore } from '@/store/testing/app-store-test-fixture'
import type { BrowserPage } from '../../../../shared/browser/workspaces/browser-workspace-types'
import {
  ENV,
  NOW,
  WT,
  makeState
} from '../web-session-tabs-sync/testing/web-session-tabs-sync.test-fixture'
import { graphState } from './graph-state'
import { buildMobileSessionTabSnapshots } from './mobile-session-snapshots'
import { buildMobileSessionWorktreeInputs } from './mobile-session-inputs'
import { mobileSessionPublicationInputs } from './mobile-session-publication-inputs'
import { canReuseMobileSessionSnapshot } from './mobile-session-capture'
import { collectDirtyMobileSessionWorkspaces } from './mobile-session-dirty-workspaces'
import { getRuntimeMobileSessionSyncKey, runtimeMobileSessionSyncKeysEqual } from './sync-key'

const PAGE = 'mirror-page'
const WORKSPACE = 'browser-workspace'
const TAB = 'layout-tab'
const GROUP = 'group'

function seedBrowserStore() {
  const store = createTestStore()
  const page: BrowserPage = {
    id: PAGE,
    workspaceId: WORKSPACE,
    worktreeId: WT,
    url: 'https://example.com/',
    title: 'Example',
    loading: false,
    faviconUrl: null,
    canGoBack: false,
    canGoForward: false,
    loadError: null,
    createdAt: NOW,
    browserRuntimeEnvironmentId: ENV
  }
  seedStore(store, {
    ...makeState({
      browserTabsByWorktree: {
        [WT]: [{ ...page, id: WORKSPACE, activePageId: PAGE, pageIds: [PAGE] }]
      },
      browserPagesByWorkspace: { [WORKSPACE]: [page] },
      remoteBrowserPageHandlesByPageId: { [PAGE]: { environmentId: ENV, remotePageId: 'R1' } },
      unifiedTabsByWorktree: {
        [WT]: [
          {
            id: TAB,
            entityId: WORKSPACE,
            groupId: GROUP,
            worktreeId: WT,
            contentType: 'browser',
            label: 'Example',
            customLabel: null,
            color: null,
            sortOrder: 0,
            createdAt: NOW
          }
        ]
      },
      groupsByWorktree: {
        [WT]: [{ id: GROUP, worktreeId: WT, activeTabId: TAB, tabOrder: [TAB] }]
      },
      layoutByWorktree: { [WT]: { type: 'leaf', groupId: GROUP } },
      activeGroupIdByWorktree: { [WT]: GROUP }
    }),
    activeWorkspaceExecutionHostId: `runtime:${ENV}`
  })
  return store
}

afterEach(() => {
  graphState.mobileSessionSnapshotCacheByWorktree.clear()
  graphState.mobileSessionPublicationSources = null
})

describe('remote browser reference synchronization', () => {
  it('publishes R2 when only the mirror page remote id changes', () => {
    const store = seedBrowserStore()
    const before = store.getState()
    const first = buildMobileSessionTabSnapshots(before)
    expect(first[0]?.tabs[0]?.tabReference).toEqual({
      unifiedTabId: TAB,
      kind: 'browser',
      browserPageId: 'R1'
    })

    store.getState().setRemoteBrowserPageHandle(PAGE, { environmentId: ENV, remotePageId: 'R2' })
    const after = store.getState()
    expect(
      runtimeMobileSessionSyncKeysEqual(
        getRuntimeMobileSessionSyncKey(before),
        getRuntimeMobileSessionSyncKey(after)
      )
    ).toBe(false)
    const dirty = collectDirtyMobileSessionWorkspaces(
      {
        state: before,
        publication: mobileSessionPublicationInputs(before),
        ambiguousTerminalTabIds: new Set()
      },
      {
        state: after,
        publication: mobileSessionPublicationInputs(after),
        ambiguousTerminalTabIds: new Set()
      }
    )
    expect(dirty).toEqual(new Set([WT]))

    const cached = graphState.mobileSessionSnapshotCacheByWorktree.get(WT)
    expect(cached).toBeDefined()
    const inputs = buildMobileSessionWorktreeInputs(
      after,
      WT,
      mobileSessionPublicationInputs(after),
      new Set()
    )
    expect(canReuseMobileSessionSnapshot(cached!.inputs, inputs)).toBe(false)

    const second = buildMobileSessionTabSnapshots(after)
    expect(second[0]?.tabs[0]?.tabReference).toEqual({
      unifiedTabId: TAB,
      kind: 'browser',
      browserPageId: 'R2'
    })

    store.getState().setRemoteBrowserPageHandle(PAGE, {
      environmentId: ENV,
      remotePageId: 'R2',
      staged: true
    })
    const provisional = buildMobileSessionTabSnapshots(store.getState())
    expect(provisional[0]?.tabs[0]?.tabReference).toEqual({
      unifiedTabId: TAB,
      kind: 'browser',
      browserPageId: null
    })
  })
})
