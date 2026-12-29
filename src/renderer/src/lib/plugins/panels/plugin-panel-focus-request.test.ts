// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { PluginHostListEntry } from '#shared/plugins/plugin-list-entry'
import { useAppStore } from '@/store/index'
import { usePluginPanelsStore } from '@/store/plugins/catalog/plugin-contribution-catalog'
import {
  currentPluginPanelFocusRequest,
  requestPluginPanelFocus
} from './plugin-panel-focus-request'

const SEARCH = 'plugin:acme.find/search'

const plugin: PluginHostListEntry = {
  pluginKey: 'acme.find',
  consentFingerprint: null,
  name: 'Find',
  version: '1.0.0',
  publisher: 'acme',
  status: 'idle',
  needsReconsent: false,
  isDev: false,
  official: false,
  bundled: false,
  capabilities: [],
  panels: [
    { id: 'search', title: 'Search', tabKey: SEARCH, focusWhenShown: true },
    { id: 'notes', title: 'Notes', tabKey: 'plugin:acme.find/notes' }
  ],
  commands: [],
  hasWorker: false,
  restarts: 0
}

beforeEach(() => usePluginPanelsStore.setState({ plugins: [plugin] }))
afterEach(() => {
  currentPluginPanelFocusRequest()?.end()
  useAppStore.setState({ rightSidebarOpen: false, activeWorktreeId: null })
  document.body.replaceChildren()
})

// A request that outlives the user's next input sends what they type in a chat to the plugin's page.
it.each([
  ['types', () => new KeyboardEvent('keydown', { key: 'a', bubbles: true })],
  ['clicks', () => new PointerEvent('pointerdown', { bubbles: true })]
])('drops a waiting panel focus once the user %s elsewhere', (_act, input) => {
  const chat = document.body.appendChild(document.createElement('textarea'))
  chat.focus()
  chat.addEventListener(input().type, (event) => event.stopPropagation())
  requestPluginPanelFocus(SEARCH)
  expect(currentPluginPanelFocusRequest()?.tabKey).toBe(SEARCH)

  chat.dispatchEvent(input())

  expect(currentPluginPanelFocusRequest()).toBeNull()
})

it('never lets a panel that did not opt in take the keyboard, nor keeps an earlier request', () => {
  requestPluginPanelFocus(SEARCH)
  requestPluginPanelFocus('plugin:acme.find/notes')

  expect(currentPluginPanelFocusRequest()).toBeNull()
})

// Leaving and returning to the same workspace while a panel loads must still drop the request.
it('drops a waiting panel focus when the workspace leaves and returns before the page is ready', () => {
  useAppStore.setState({ rightSidebarOpen: true, activeWorktreeId: 'wt-a' })
  requestPluginPanelFocus(SEARCH)
  expect(currentPluginPanelFocusRequest()?.tabKey).toBe(SEARCH)

  useAppStore.setState({ activeWorktreeId: 'wt-b' })
  useAppStore.setState({ activeWorktreeId: 'wt-a' })

  expect(currentPluginPanelFocusRequest()).toBeNull()
})
