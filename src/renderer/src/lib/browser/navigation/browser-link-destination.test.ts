import { describe, expect, it, vi } from 'vitest'
import type { AppState } from '@/store/types'
import type { BrowserLinkDestination } from './browser-link-destination'

vi.mock('./browser-link-owner', () => ({ createBrowserLinkHostMatcher: () => () => true }))

const { selectBrowserLinkDestination } = await import('./browser-link-destination')

const destination: BrowserLinkDestination = {
  worktreeId: 'wt',
  executionHostId: 'local',
  browserRuntimeEnvironmentId: null,
  profileHostId: 'local',
  sessionProfileId: null,
  sessionPartition: null,
  resource: { kind: 'website', url: 'https://example.com/' }
}
const intent = { sourceTabId: 'term', workspaceId: 'wt', hostId: null, initialGroupId: 'src' }
const terminal = { id: 'term', entityId: 'pty', groupId: 'src', contentType: 'terminal' }

function stateFor(placement: 'beside-source' | 'current-group', withBrowser: boolean): AppState {
  const browser = { id: 'web', entityId: 'bw', groupId: 'side', contentType: 'browser' }
  return {
    repos: [],
    worktreesByRepo: {},
    settings: { openLinksInAppPlacement: placement },
    activeOrcaProfileId: null,
    browserSessionProfilesByHostId: {},
    remoteBrowserPageHandlesByPageId: {},
    groupsByWorktree: {
      wt: withBrowser
        ? [
            { id: 'src', activeTabId: 'term', tabOrder: ['term'] },
            { id: 'side', activeTabId: 'web', tabOrder: ['web'] }
          ]
        : [{ id: 'src', activeTabId: 'term', tabOrder: ['term'] }]
    },
    layoutByWorktree: {
      wt: withBrowser
        ? {
            type: 'split',
            direction: 'horizontal',
            first: { type: 'leaf', groupId: 'src' },
            second: { type: 'leaf', groupId: 'side' }
          }
        : { type: 'leaf', groupId: 'src' }
    },
    activeGroupIdByWorktree: { wt: 'src' },
    unifiedTabsByWorktree: { wt: withBrowser ? [terminal, browser] : [terminal] },
    browserTabsByWorktree: { wt: withBrowser ? [{ id: 'bw', pageIds: [] }] : [] },
    browserPagesByWorkspace: {}
  } as unknown as AppState
}

describe('selectBrowserLinkDestination placement setting', () => {
  it('splits beside a lone pane by default, and opens a tab in it with current-group', () => {
    expect(
      selectBrowserLinkDestination(stateFor('beside-source', false), destination, intent)
    ).toEqual({
      status: 'ready',
      split: { sourceGroupId: 'src', splitDirection: 'right', activate: false },
      match: null
    })
    expect(
      selectBrowserLinkDestination(stateFor('current-group', false), destination, intent)
    ).toEqual({ status: 'ready', groupId: 'src', match: null })
  })

  it('current-group keeps the link in the source group even when a browser is visible beside it', () => {
    expect(
      selectBrowserLinkDestination(stateFor('beside-source', true), destination, intent)
    ).toEqual({
      status: 'ready',
      groupId: 'side',
      match: null
    })
    expect(
      selectBrowserLinkDestination(stateFor('current-group', true), destination, intent)
    ).toEqual({
      status: 'ready',
      groupId: 'src',
      match: null
    })
  })
})
