import { expect, it, vi } from 'vitest'

const state = vi.hoisted(() => {
  const holder: { actionState: unknown } = { actionState: null }
  return holder
})
vi.mock('../actions/browser-extension-action-icon', () => ({}))
vi.mock('../actions/browser-extension-action-registry', () => ({
  getBrowserExtensionActionState: () => state.actionState,
  notifyBrowserExtensionActionsChanged: vi.fn()
}))
vi.mock('../tabs-and-windows/browser-extension-tab-model', () => ({}))
vi.mock('../actions/browser-extension-toolbar-pins', () => ({}))
vi.mock('../actions/browser-extension-popup-request', () => ({}))
vi.mock('../tabs-and-windows/browser-extension-agent-caller', () => ({}))

import {
  BrowserExtensionActionState,
  readManifestActionDefaults
} from '../actions/browser-extension-action-state'
import {
  getBrowserExtensionNamespace,
  type BrowserExtensionCaller
} from '../api-runtime/browser-extension-namespace-registry'
import { registerActionNamespace } from './action'

it('treats a null tabId as no tab, changing and reading the global value as Chrome does', () => {
  const actionState = new BrowserExtensionActionState(readManifestActionDefaults({}, 'Notes'))
  state.actionState = actionState
  registerActionNamespace()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these methods read only the extension and the profile id.
  const caller = {
    extension: { id: 'a'.repeat(32), manifest: {} },
    browserProfileId: 'profile'
  } as unknown as BrowserExtensionCaller
  const methods = getBrowserExtensionNamespace('action')?.methods

  methods?.setBadgeText.invoke(caller, [{ text: '3', tabId: null }])
  methods?.disable.invoke(caller, [null])

  expect(actionState.get().badgeText).toBe('3')
  expect(actionState.get().enabled).toBe(false)
  expect(methods?.getBadgeText.invoke(caller, [{ tabId: null }])).toBe('3')
})
