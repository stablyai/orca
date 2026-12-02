import { expect, it } from 'vitest'
import type { PluginHostListEntry } from '../../../../../shared/plugins/plugin-list-entry'
import { collectPluginStatusBarItems } from './plugin-status-bar-items'

it('preserves manifest placement through runtime changes and defaults omitted placement to right', () => {
  const leftItem = { id: 'mode', text: 'Mode', alignment: 'left' as const }
  const plugin: PluginHostListEntry = {
    pluginKey: 'samples.demo',
    consentFingerprint: null,
    name: 'Demo',
    version: '1.0.0',
    publisher: 'samples',
    status: 'running',
    needsReconsent: false,
    isDev: false,
    official: false,
    bundled: false,
    capabilities: [],
    panels: [],
    commands: [],
    statusBarItems: [leftItem, { id: 'legacy', text: 'Legacy' }],
    hasWorker: true,
    restarts: 0
  }

  expect(
    collectPluginStatusBarItems([plugin], {
      'samples.demo': { mode: { text: 'Updated', icon: 'bell', tone: 'warning' } }
    })
  ).toMatchObject([
    { alignment: 'left', text: 'Updated', icon: 'bell', tone: 'warning' },
    { alignment: 'right', text: 'Legacy' }
  ])
})
