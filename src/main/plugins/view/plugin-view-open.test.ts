import { expect, it, vi } from 'vitest'
import type { WebContents } from 'electron'
import { testPluginManifest } from '../plugin-service.test-fixture'
import { createPluginViewDesktop } from './plugin-view-desktop'

vi.mock('./plugin-view-renderer-relay', () => ({
  requestPluginViewFromRenderer: vi.fn(() => Promise.resolve({ requestId: 'req-1', ok: true }))
}))

it('reports page placement for full-page panels and omits it for sidebar panels', async () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: open only checks isDestroyed on WebContents.
  const contents = { isDestroyed: () => false } as unknown as WebContents
  const view = createPluginViewDesktop({
    rendererContents: () => contents,
    editorContents: () => Promise.reject(new Error('unused')),
    windowShown: () => false,
    source: {
      approved: {
        pluginKey: 'samples.board',
        rootDir: '/plugins/board',
        manifest: testPluginManifest({
          id: 'board',
          contributes: {
            panels: [
              { id: 'home', title: 'Board', entry: 'home.html', placement: 'page' },
              { id: 'stats', title: 'Stats', entry: 'stats.html' }
            ]
          }
        }),
        consentFingerprint: 'fp-1',
        contentHash: 'hash-1',
        isDev: false
      },
      revision: 'rev-1'
    },
    logsSince: () => ({ lines: [], cursor: '' }),
    guestsOf: () => [],
    imageFromBitmap: () => {
      throw new Error('unused')
    }
  })

  expect(await view.open({ pluginKey: 'samples.board' })).toEqual({
    pluginKey: 'samples.board',
    kind: 'panel',
    panelId: 'home',
    title: 'Board',
    placement: 'page'
  })
  expect(await view.open({ pluginKey: 'samples.board', panelId: 'stats' })).toEqual({
    pluginKey: 'samples.board',
    kind: 'panel',
    panelId: 'stats',
    title: 'Stats'
  })
})
