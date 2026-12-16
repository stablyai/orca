import { describe, expect, it } from 'vitest'
import type { BrowserPage } from '../../../shared/browser/workspaces/browser-workspace-types'
import { applyOverlayPatchToEntry } from './remote-server-desktop-overlay-mutate'
import {
  emptyOverlayBucket,
  type PersistedServerOverlay
} from './remote-server-desktop-overlay-parse'

const TAB = 'desktop-only-tab'

function page(id: string, url: string): BrowserPage {
  return {
    id,
    workspaceId: TAB,
    worktreeId: 'repo::/ws',
    url,
    title: url,
    loading: false,
    faviconUrl: null,
    canGoBack: false,
    canGoForward: false,
    loadError: null,
    createdAt: 1,
    browserRuntimeEnvironmentId: null
  }
}

/** The page saved by the window this desktop had open before it restarted. */
function savedByEarlierWindow(): PersistedServerOverlay {
  return {
    draftsInitialized: true,
    byWindow: {
      'old-win': {
        ...emptyOverlayBucket(),
        browserPages: { [TAB]: [page('a', 'https://saved.test/')] }
      }
    }
  }
}

describe('saving a tab whose first page is still the server-shell stand-in', () => {
  it('keeps the page saved under the stand-in’s id and adds the new page', () => {
    const entry = savedByEarlierWindow()
    applyOverlayPatchToEntry(
      entry,
      'win',
      {
        browserPagesSet: { [TAB]: [page('a', 'about:blank'), page('b', 'https://added.test/')] },
        browserPagesKeepSaved: { [TAB]: ['a'] }
      },
      () => false
    )
    expect(entry.byWindow.win?.browserPages[TAB]?.map((p) => p.url)).toEqual([
      'https://saved.test/',
      'https://added.test/'
    ])
    // The earlier window's copy moved here rather than staying as a second claim.
    expect(entry.byWindow['old-win']).toBeUndefined()
  })

  it('drops a stand-in nothing was saved for instead of saving the blank page', () => {
    const entry: PersistedServerOverlay = { draftsInitialized: true, byWindow: {} }
    applyOverlayPatchToEntry(entry, 'win', {
      browserPagesSet: { [TAB]: [page('a', 'about:blank'), page('b', 'https://added.test/')] },
      browserPagesKeepSaved: { [TAB]: ['a'] }
    })
    expect(entry.byWindow.win?.browserPages[TAB]?.map((p) => p.id)).toEqual(['b'])
  })

  it('forgets pages closed since, when only the stand-in is left', () => {
    const entry = savedByEarlierWindow()
    entry.byWindow['old-win']!.browserPages[TAB] = [
      page('a', 'https://saved.test/'),
      page('b', 'https://closed.test/')
    ]
    applyOverlayPatchToEntry(
      entry,
      'win',
      {
        browserPagesSet: { [TAB]: [page('a', 'about:blank')] },
        browserPagesKeepSaved: { [TAB]: ['a'] }
      },
      () => false
    )
    expect(entry.byWindow.win?.browserPages[TAB]?.map((p) => p.url)).toEqual([
      'https://saved.test/'
    ])
  })

  it('removes the tab’s saved pages when its only stand-in has nothing saved', () => {
    const entry: PersistedServerOverlay = {
      draftsInitialized: true,
      byWindow: {
        win: {
          ...emptyOverlayBucket(),
          browserPages: { [TAB]: [page('b', 'https://closed.test/')] }
        }
      }
    }
    applyOverlayPatchToEntry(entry, 'win', {
      browserPagesSet: { [TAB]: [page('a', 'about:blank')] },
      browserPagesKeepSaved: { [TAB]: ['a'] }
    })
    expect(entry.byWindow.win).toBeUndefined()
  })
})
