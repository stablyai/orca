import { describe, expect, it } from 'vitest'
import { getKeybindingDefinition } from '../../../../../shared/keybindings/definitions'
import type {
  KeybindingDefinition,
  KeybindingOverrides
} from '../../../../../shared/keybindings/types'
import { buildShortcutRowVisibility } from './shortcut-row-visibility'

function requireDashboardDefinition(): KeybindingDefinition {
  const definition = getKeybindingDefinition('dashboard.toggle')
  if (!definition) {
    throw new Error('dashboard.toggle must stay registered')
  }
  return definition
}

const dashboard = requireDashboardDefinition()

function dashboardRow(agentDashboardEnabled: boolean, keybindings: KeybindingOverrides) {
  const { shortcutRows } = buildShortcutRowVisibility({
    groups: [{ key: 'Global', title: 'Global', items: [dashboard] }],
    keybindings,
    conflictByAction: new Map(),
    terminalShortcutPolicy: 'orca-first',
    platform: 'darwin',
    managedBrowserCreationEnabled: true,
    mobileEmulatorCreationEnabled: true,
    agentDashboardEnabled,
    settingsSearchQuery: '',
    shortcutQuery: '',
    shortcutFilter: 'all'
  })
  return shortcutRows.find((row) => row.item.id === 'dashboard.toggle')
}

describe('buildShortcutRowVisibility for the Agent Dashboard row', () => {
  const saved = { 'dashboard.toggle': ['Mod+Alt+Shift+J'] }

  it('lists the editable row while the dashboard is on', () => {
    expect(dashboardRow(true, {})).toMatchObject({ clearOnly: false })
    expect(dashboardRow(true, saved)).toMatchObject({ clearOnly: false, modified: true })
  })

  it('hides the row while off when nothing is saved, so an inert action cannot be bound', () => {
    expect(dashboardRow(false, {})).toBeUndefined()
  })

  it('keeps a saved chord as a clear-only row while off, without a terminal status', () => {
    expect(dashboardRow(false, saved)).toMatchObject({
      clearOnly: true,
      modified: true,
      effective: ['Mod+Alt+Shift+J'],
      terminalStatus: undefined
    })
  })
})
