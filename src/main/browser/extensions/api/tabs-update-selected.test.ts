import { beforeEach, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ activate: vi.fn() }))
vi.mock('../tabs-and-windows/browser-extension-requested-navigation', () => ({}))
vi.mock('../tabs-and-windows/browser-extension-tab-model', () => ({
  activateBrowserExtensionTab: state.activate,
  describeBrowserExtensionTab: (_extension: unknown, entry: { contents: { id: number } }) => ({
    id: entry.contents.id
  }),
  listBrowserExtensionTabs: () => [],
  requireCallerTab: (_caller: unknown, id: number) => ({ contents: { id } }),
  resolveCallerWindowId: () => 1
}))
vi.mock('../tabs-and-windows/browser-extension-tab-open', () => ({}))
vi.mock('../tabs-and-windows/browser-extension-discarded-tab-model', () => ({
  findBrowserExtensionDiscardedTab: () => null,
  listBrowserExtensionDiscardedTabs: () => []
}))
vi.mock('../tabs-and-windows/browser-extension-agent-caller', () => ({
  findBrowserExtensionCallerAgentPage: () => null
}))
vi.mock('../tabs-and-windows/browser-extension-window-model', () => ({}))
vi.mock('./tabs-capture', () => ({ captureVisibleTabMethod: { invoke: vi.fn() } }))
vi.mock('./tabs-page-methods', () => ({ tabsPageMethods: {} }))

import {
  getBrowserExtensionNamespace,
  type BrowserExtensionCaller
} from '../api-runtime/browser-extension-namespace-registry'
import { registerTabsNamespace } from './tabs'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: update reads only the session and the extension, which the mocked tab model ignores.
const caller = {
  session: {},
  extension: { id: 'a'.repeat(32) }
} as unknown as BrowserExtensionCaller

beforeEach(() => {
  state.activate.mockClear()
  registerTabsNamespace()
})

it('activates the tab for the deprecated `selected: true`, as Chrome does', async () => {
  const update = getBrowserExtensionNamespace('tabs')?.methods.update

  await update?.invoke(caller, [7, { selected: true }])

  expect(state.activate).toHaveBeenCalledWith({ contents: { id: 7 } })
})

it('lets `active` win over `selected`, as Chrome does', async () => {
  const update = getBrowserExtensionNamespace('tabs')?.methods.update

  await update?.invoke(caller, [7, { selected: true, active: false }])

  expect(state.activate).not.toHaveBeenCalled()
})
