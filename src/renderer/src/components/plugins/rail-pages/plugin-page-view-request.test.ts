// @vitest-environment happy-dom

import { afterEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { usePluginPanelsStore } from '@/store/plugins/catalog/plugin-contribution-catalog'
import { showPluginPage } from './plugin-page-navigation'
import { openPluginPageView } from './plugin-page-view-request'

const PAGE = 'plugin:acme.fleet/home'

afterEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  usePluginPanelsStore.setState(usePluginPanelsStore.getInitialState(), true)
  window.localStorage.clear()
})

it('captures a page only while Orca shows it, and never changes the view', async () => {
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
  const capture = (): ReturnType<typeof openPluginPageView> =>
    openPluginPageView(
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
  // Settings may hold unsaved edits; Tasks is a full page a person may be working in.
  for (const activeView of ['settings', 'tasks', 'terminal'] as const) {
    useAppStore.setState({ activeView })
    expect(await capture()).toMatchObject({ ok: false, code: 'not_shown' })
    expect(useAppStore.getState().activeView).toBe(activeView)
  }
  showPluginPage(PAGE)
  expect(await capture()).toMatchObject({ ok: true })
})
