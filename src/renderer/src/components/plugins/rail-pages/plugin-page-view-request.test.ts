// @vitest-environment happy-dom

import { afterEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { usePluginPanelsStore } from '@/store/plugins/catalog/plugin-contribution-catalog'
import { openPluginPageView } from './plugin-page-view-request'

const PAGE = 'plugin:acme.fleet/home'

afterEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  usePluginPanelsStore.setState(usePluginPanelsStore.getInitialState(), true)
  window.localStorage.clear()
})

it('refuses to capture a page while Settings is open, which may hold unsaved edits', async () => {
  usePluginPanelsStore.getState().setPlugins([
    {
      pluginKey: 'acme.fleet',
      consentFingerprint: 'test',
      name: 'Fleet',
      version: '1.0.0',
      publisher: 'acme',
      status: 'idle',
      needsReconsent: false,
      isDev: false,
      official: false,
      bundled: false,
      capabilities: [],
      panels: [{ id: 'home', title: 'Home', tabKey: PAGE, page: true }],
      commands: [],
      hasWorker: false,
      restarts: 0
    }
  ])
  useAppStore.setState({ activeView: 'settings' })
  const reply = await openPluginPageView(
    {
      requestId: 'shot',
      kind: 'open-panel',
      pluginKey: 'acme.fleet',
      panelId: 'home',
      capture: { guestRevision: null, timeoutMs: 1 }
    },
    PAGE,
    async (requestId) => ({ requestId, ok: true })
  )
  expect(reply).toMatchObject({ ok: false, code: 'not_shown' })
  expect(useAppStore.getState().activeView).toBe('settings')
})
