import { describe, expect, it } from 'vitest'
import { withMainRowFacts } from './main-session-tab-rows'

const browser = {
  id: 'tab',
  type: 'browser' as const,
  browserWorkspaceId: 'workspace',
  browserPageId: 'page',
  title: 'Example Domain',
  url: 'https://example.com/',
  loading: false,
  canGoBack: false,
  canGoForward: false,
  isActive: false
}

describe('withMainRowFacts', () => {
  it('drops a closed browser page when the projected layout has no tabs', () => {
    const rows = withMainRowFacts(
      {
        worktree: 'worktree',
        activeGroupId: null,
        activeTabId: null,
        activeTabType: null,
        tabGroups: [],
        tabs: []
      },
      {
        windowView: null,
        held: {
          worktree: 'worktree',
          publicationEpoch: 'test',
          snapshotVersion: 1,
          activeGroupId: 'group',
          activeTabId: browser.id,
          activeTabType: 'browser',
          tabGroups: [{ id: 'group', tabOrder: [browser.id], activeTabId: browser.id }],
          tabs: [browser]
        },
        keepsRuntimePage: () => true,
        runtimePageIds: () => new Set(),
        livePage: () => ({ certificateFailure: null })
      }
    )

    expect(rows.tabs).toEqual([])
  })
})
