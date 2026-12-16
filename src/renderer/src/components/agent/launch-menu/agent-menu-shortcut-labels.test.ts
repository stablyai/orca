import { describe, expect, it } from 'vitest'
import { agentTabActionId } from '../../../../../shared/keybindings/definitions'
import { getUnavailableKeybindingActionIds } from '../../../../../shared/keybindings/keybinding-feature-gates'
import type { KeybindingOverrides } from '../../../../../shared/keybindings/types'
import {
  agentPickerSurfaceReady,
  type NewTabAgentMenuRow
} from '../../../../../shared/agent-launch/picker/agent-launch-picker-rows'
import { agentMenuShortcutLabels } from './agent-menu-shortcut-labels'

describe('agentMenuShortcutLabels', () => {
  // A hand-edited file can give the Dashboard toggle the same chord as an agent's new-tab shortcut.
  const keybindings: KeybindingOverrides = {
    [agentTabActionId('claude')]: ['Mod+Alt+Shift+J'],
    'dashboard.toggle': ['Mod+Alt+Shift+J']
  }

  it('shows the agent chord when the Dashboard is off, since main lets that key through', () => {
    const unavailable = getUnavailableKeybindingActionIds({
      experimentalAgentDashboardPopout: false
    })
    expect(
      agentMenuShortcutLabels('wt-1', keybindings, 'darwin', false, unavailable).get('claude')
    ).toBeTruthy()
  })
})

describe('agentPickerSurfaceReady', () => {
  // Its chat installs the agent first, while its CLI is ready; a launch chord only belongs beside the ready one.
  const entry = {
    rows: [
      { kind: 'chat', agent: 'claude', setup: true },
      { kind: 'cli', agent: 'claude' }
    ] satisfies NewTabAgentMenuRow[]
  }

  it('hides the chord beside a setup chat and keeps it beside the ready CLI', () => {
    expect(agentPickerSurfaceReady(entry, 'chat')).toBe(false)
    expect(agentPickerSurfaceReady(entry, 'terminal')).toBe(true)
  })
})
