import { expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { buildBrowserPage, buildWorkspaceFromPage } from './browser-page-records'

it('a server-shell stand-in that navigates stays a real page when it returns to blank', () => {
  const standIn = {
    ...buildBrowserPage('ws-0', 'wt-0', 'about:blank', ''),
    shellFallbackUrl: 'about:blank'
  }
  useAppStore.setState({
    browserPagesByWorkspace: { 'ws-0': [standIn] },
    browserTabsByWorktree: {
      'wt-0': [buildWorkspaceFromPage('ws-0', 'wt-0', standIn, [standIn.id])]
    }
  })
  const pageNow = () => useAppStore.getState().browserPagesByWorkspace['ws-0']?.[0]

  // Re-committing the stand-in's own URL leaves it a stand-in.
  useAppStore.getState().setBrowserPageUrl(standIn.id, 'about:blank')
  expect(pageNow()?.shellFallbackUrl).toBe('about:blank')

  useAppStore.getState().setBrowserPageUrl(standIn.id, 'https://example.com/')
  expect(pageNow()).not.toHaveProperty('shellFallbackUrl')

  // Back to blank on purpose: the overlay must save this, not keep the older page.
  useAppStore.getState().setBrowserPageUrl(standIn.id, 'about:blank')
  expect(pageNow()?.url).toBe('about:blank')
  expect(pageNow()).not.toHaveProperty('shellFallbackUrl')
})
