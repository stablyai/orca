import { describe, expect, it, vi } from 'vitest'
import type { AppState } from '@/store/types'
import type { BrowserLinkDestination } from './browser-link-destination'

// Owner and session checks have their own guards; this covers which candidate wins.
vi.mock('./browser-link-owner', () => ({ createBrowserLinkHostMatcher: () => () => true }))
vi.mock('./browser-link-session', () => ({ createBrowserLinkSessionMatcher: () => () => true }))

const { findReusableBrowserLinkTab } = await import('./browser-link-tab-reuse')

const WT = 'wt'
const destination: BrowserLinkDestination = {
  worktreeId: WT,
  executionHostId: 'local',
  browserRuntimeEnvironmentId: null,
  profileHostId: 'local',
  sessionProfileId: null,
  sessionPartition: null,
  resource: { kind: 'website', url: 'https://example.com/' }
}

// Groups a (focused, terminal), b (shows browser "visible"), c (terminal over browser "hidden").
function state(activeGroupId: string, focusedAt: { visible: number; hidden: number }): AppState {
  const tab = (id: string, groupId: string, contentType: string, lastFocusedAt = 0) => ({
    id,
    groupId,
    entityId: id,
    contentType,
    executionHostId: 'local',
    lastFocusedAt
  })
  const browser = (id: string) => ({ id, activePageId: `${id}-page` })
  const page = (id: string) => [
    {
      id: `${id}-page`,
      workspaceId: id,
      worktreeId: WT,
      url: 'https://old.example/',
      browserRuntimeEnvironmentId: null
    }
  ]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields the selector reads.
  return {
    settings: { openLinksInExistingBrowserTab: true },
    repos: [],
    worktreesByRepo: {},
    remoteBrowserPageHandlesByPageId: {},
    layoutByWorktree: {
      [WT]: {
        type: 'split',
        direction: 'horizontal',
        first: { type: 'leaf', groupId: 'a' },
        second: {
          type: 'split',
          direction: 'horizontal',
          first: { type: 'leaf', groupId: 'b' },
          second: { type: 'leaf', groupId: 'c' }
        }
      }
    },
    groupsByWorktree: {
      [WT]: [
        { id: 'a', activeTabId: 'term-a' },
        { id: 'b', activeTabId: 'visible' },
        { id: 'c', activeTabId: 'term-c' }
      ]
    },
    activeGroupIdByWorktree: { [WT]: activeGroupId },
    unifiedTabsByWorktree: {
      [WT]: [
        tab('term-a', 'a', 'terminal'),
        tab('visible', 'b', 'browser', focusedAt.visible),
        tab('term-c', 'c', 'terminal'),
        tab('hidden', 'c', 'browser', focusedAt.hidden)
      ]
    },
    browserTabsByWorktree: { [WT]: [browser('visible'), browser('hidden')] },
    browserPagesByWorkspace: { visible: page('visible'), hidden: page('hidden') }
  } as unknown as AppState
}

describe('findReusableBrowserLinkTab', () => {
  it('takes the focused group visible tab even when another was focused more recently', () => {
    expect(
      findReusableBrowserLinkTab(state('b', { visible: 1, hidden: 2 }), destination, null)
    ).toMatchObject({ unifiedTabId: 'visible', groupId: 'b' })
  })

  it('compares an unfocused visible tab with hidden ones by last focus', () => {
    expect(
      findReusableBrowserLinkTab(state('a', { visible: 1, hidden: 2 }), destination, null)
    ).toMatchObject({ unifiedTabId: 'hidden', groupId: 'c' })
  })
})
