import { afterEach, expect, it } from 'vitest'
import type { BrowserWorkspace } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import {
  _resetPendingTabFactsForTests,
  expectTabFacts
} from '@/runtime/workspace-layout/intents/layout-owner-pending-tab-facts'
import { makeBrowserTab } from '@/store/slices/browser/browser-tab.test-fixture'
import { mergeFrameBrowserTab } from './frame-browser-tab-merge'

const DESKTOP_ONLY = { browserHostClientId: 'host-a', desktopOnly: true as const, savedAt: 1 }

function tab(overrides: Partial<BrowserWorkspace> = {}): BrowserWorkspace {
  return makeBrowserTab({ id: 'b-1', worktreeId: 'w', url: 'https://x.test/', ...overrides })
}

afterEach(() => {
  _resetPendingTabFactsForTests()
})

it('keeps the profile the window switched a desktop-only tab to when a frame redraws it', () => {
  const here = tab({ clientHost: DESKTOP_ONLY, sessionProfileId: 'personal', label: 'old' })
  const frame = tab({ clientHost: DESKTOP_ONLY, sessionProfileId: 'work', label: 'new' })
  const merged = mergeFrameBrowserTab(here, frame)
  expect(merged.sessionProfileId).toBe('personal')
  expect(merged.label).toBe('new')
})

it('takes the frame’s profile for a tab the server runs', () => {
  const merged = mergeFrameBrowserTab(
    tab({ sessionProfileId: 'personal' }),
    tab({ sessionProfileId: 'work' })
  )
  expect(merged.sessionProfileId).toBe('work')
})

it('opens a new desktop-only tab in the profile this window opened it with', () => {
  const opening = tab({ sessionProfileId: 'work', sessionPartition: 'persist:work' })
  expectTabFacts({
    worktreeId: 'w',
    tabId: 'tab-1',
    label: 'x',
    browser: { record: opening, pages: [] }
  })
  // Main's frame names no profile: nothing is saved for a tab that did not exist yet.
  const drawn = mergeFrameBrowserTab(undefined, tab({ clientHost: DESKTOP_ONLY }))
  expect(drawn.sessionProfileId).toBe('work')
  expect(drawn.sessionPartition).toBe('persist:work')
})
