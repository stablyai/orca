import { describe, expect, it } from 'vitest'
import { withMainRowFacts } from './main-session-tab-rows'

const browser = {
  id: 'tab',
  type: 'browser' as const,
  browserWorkspaceId: 'workspace',
  browserPageId: 'page',
  title: 'Example Domain',
  url: 'https://example.com/',
  loaded: false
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
          activeGroupId: 'group',
          activeTabId: browser.id,
          activeTabType: 'browser',
          tabGroups: [{ id: 'group', tabOrder: [browser.id] }],
          tabs: [browser]
        },
        keepsRuntimePage: () => true,
        runtimePageIds: () => new Set(),
        livePage: () => ({})
      }
    )

    expect(rows.tabs).toEqual([])
  })
})
