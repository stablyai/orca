// @vitest-environment happy-dom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { usePluginPanelsStore } from '@/store/plugins/catalog/plugin-contribution-catalog'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'

// The frame itself needs a main process; only the header is of interest here.
vi.mock('@/components/right-sidebar/plugin-panels/RetainedPluginPanels', () => ({
  RetainedPluginPanels: () => null
}))

import PluginPageSurface from './PluginPageSurface'

afterEach(() => {
  cleanup()
  useAppStore.setState(useAppStore.getInitialState(), true)
  usePluginPanelsStore.setState(usePluginPanelsStore.getInitialState(), true)
})

it("names the plugin in the page's heading when it would read as Orca's own page", () => {
  useAppStore.setState({
    settings: { ...getDefaultSettings('/home/test'), pluginSystemEnabled: true },
    activeView: 'plugins'
  })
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
      panels: [{ id: 'home', title: 'Tasks', tabKey: 'plugin:acme.fleet/home', page: true }],
      commands: [],
      hasWorker: false,
      restarts: 0
    }
  ])
  render(
    <TooltipProvider>
      <PluginPageSurface tabKey="plugin:acme.fleet/home" />
    </TooltipProvider>
  )
  // In the heading, because the muted text beside it is hidden in a narrow window.
  expect(screen.getByRole('heading').textContent).toBe('Tasks (acme.fleet)')
})
