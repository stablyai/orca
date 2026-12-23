import { describe, expect, it } from 'vitest'
import { getKeybindingDefinition } from '../../../../../shared/keybindings/definitions'
import { getDefaultBindings } from '../../../../../shared/keybindings/effective'
import type {
  KeybindingActionId,
  KeybindingDefinition,
  KeybindingOverrides
} from '../../../../../shared/keybindings/types'
import { buildShortcutRowVisibility } from './shortcut-row-visibility'

function requireDefinition(actionId: KeybindingActionId): KeybindingDefinition {
  const definition = getKeybindingDefinition(actionId)
  if (!definition) {
    throw new Error(`${actionId} must stay registered`)
  }
  return definition
}

function row(
  actionId: KeybindingActionId,
  platform: NodeJS.Platform,
  keybindings: KeybindingOverrides,
  agentDashboardEnabled = true
) {
  const { shortcutRows } = buildShortcutRowVisibility({
    groups: [{ title: 'Global', items: [requireDefinition(actionId)] }],
    keybindings,
    commonOverrides: {},
    conflictByAction: new Map(),
    terminalShortcutPolicy: 'orca-first',
    platform,
    managedBrowserCreationEnabled: true,
    mobileEmulatorCreationEnabled: true,
    agentDashboardEnabled,
    settingsSearchQuery: '',
    shortcutQuery: '',
    shortcutFilter: 'all'
  })
  return shortcutRows.find((candidate) => candidate.item.id === actionId)
}

function dashboardRow(agentDashboardEnabled: boolean, keybindings: KeybindingOverrides) {
  return row('dashboard.toggle', 'darwin', keybindings, agentDashboardEnabled)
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

describe('buildShortcutRowVisibility modified state', () => {
  it('does not count the default saved by a reset as a modification', () => {
    const defaults = getDefaultBindings(requireDefinition('worktree.palette'), 'win32')
    expect(row('worktree.palette', 'win32', { 'worktree.palette': defaults })).toMatchObject({
      effective: defaults,
      modified: false
    })
  })

  it('counts a custom chord as a modification', () => {
    expect(
      row('worktree.palette', 'win32', { 'worktree.palette': ['Mod+Alt+Shift+P'] })
    ).toMatchObject({ modified: true })
  })

  it('keeps an empty record modified, since Disable and Reset both save [] for an empty default', () => {
    expect(row('terminal.clear', 'darwin', { 'terminal.clear': [] })).toMatchObject({
      effective: [],
      modified: true
    })
  })
})
