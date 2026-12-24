import { EventEmitter } from 'node:events'
import { beforeEach, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  emit: vi.fn(),
  frame: { processId: 4, parent: null, isDestroyed: () => false }
}))
vi.mock('electron', () => ({
  webFrameMain: {
    fromId(processId: number, routingId: number) {
      if (!Number.isInteger(processId) || !Number.isInteger(routingId)) {
        throw new TypeError('webFrameMain.fromId requires both frame IDs')
      }
      return state.frame
    }
  }
}))
vi.mock('../api-runtime/browser-extension-api-host', () => ({
  emitBrowserExtensionEvent: state.emit
}))
vi.mock('../tabs-and-windows/browser-extension-tab-model', () => ({}))

import { observeBrowserExtensionWebNavigation } from './web-navigation'

beforeEach(() => {
  state.emit.mockClear()
})

function observeTab() {
  const contents = Object.assign(new EventEmitter(), { id: 7, session: {} })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the observer reads only on, id and session for these events.
  observeBrowserExtensionWebNavigation(contents as unknown as Electron.WebContents)
  return contents
}

it('ignores a frameless unload failure but reports the next frame navigation error', () => {
  const contents = observeTab()
  contents.emit('did-fail-load', {}, -3, 'ERR_ABORTED', 'https://example.com/old', true)
  contents.emit('did-fail-load', {}, -3, 'ERR_ABORTED', 'https://example.com/new', true, 4, 1)

  expect(
    state.emit.mock.calls.map(([, , event, [details]]) => [event, details.url, details.error])
  ).toEqual([['onErrorOccurred', 'https://example.com/new', 'net::ERR_ABORTED']])
})

it('reports a same-URL in-page navigation as a history state update, as Chrome does', () => {
  const contents = observeTab()
  contents.emit('did-frame-navigate', {}, 'https://example.com/app#top', 200, 'OK', true, 4, 1)
  contents.emit('did-navigate-in-page', {}, 'https://example.com/app#top', true, 4, 1)
  contents.emit('did-navigate-in-page', {}, 'https://example.com/app#details', true, 4, 1)

  expect(state.emit.mock.calls.map((call) => [call[2], call[3][0].url])).toEqual([
    ['onCommitted', 'https://example.com/app#top'],
    ['onHistoryStateUpdated', 'https://example.com/app#top'],
    ['onReferenceFragmentUpdated', 'https://example.com/app#details']
  ])
})
