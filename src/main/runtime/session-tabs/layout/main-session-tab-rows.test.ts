import { expect, it } from 'vitest'
import type { RuntimeMobileSessionBrowserTab } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import { browserPageUnlisted } from '../../browser/commands/browser-live-registered-pages'
import { readBrowserTabBar } from '../../browser/tabs/browser-tab-listing'
import { withMainRowFacts } from './main-session-tab-rows'

const row = (page: string): RuntimeMobileSessionBrowserTab => ({
  type: 'browser',
  id: `tab-${page}`,
  title: page,
  browserWorkspaceId: `workspace-${page}`,
  browserPageId: page,
  url: 'https://example.com/',
  loading: false,
  canGoBack: false,
  canGoForward: false,
  isActive: false
})

it('refuses pages gone or run elsewhere, not one the window has yet to report', () => {
  const rows = withMainRowFacts(
    {
      worktree: 'workspace',
      activeGroupId: null,
      activeTabId: null,
      activeTabType: null,
      tabs: [row('reported'), row('opening'), row('on a paired server'), row('closed')]
    },
    {
      windowView: {
        activeGroupId: null,
        browserPagesElsewhere: ['on a paired server'],
        browserPageInventory: [
          {
            browserPageId: 'reported',
            browserWorkspaceId: 'workspace-reported',
            title: 'reported',
            url: 'https://example.com/',
            profileId: null,
            loadError: null,
            certificateFailure: null
          }
        ]
      },
      held: undefined,
      keepsRuntimePage: () => false,
      runtimePageIds: () => new Set(),
      layoutHasPage: (page) => page !== 'closed',
      livePage: () => ({ certificateFailure: null })
    }
  )
  const held = new Map([['workspace', { ...rows, publicationEpoch: 'epoch', snapshotVersion: 1 }]])
  const host = { readBrowserTabBar: (id?: string) => readBrowserTabBar(held, id, () => true) }
  const refused = ['reported', 'opening', 'on a paired server', 'closed'].filter((page) =>
    browserPageUnlisted(host, 'workspace', page)
  )
  expect(refused).toEqual(['on a paired server', 'closed'])
})
