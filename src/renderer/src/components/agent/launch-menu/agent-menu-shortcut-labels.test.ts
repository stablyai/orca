import { describe, expect, it } from 'vitest'
import { agentTabActionId } from '../../../../../shared/keybindings/definitions'
import { getUnavailableKeybindingActionIds } from '../../../../../shared/keybindings/keybinding-feature-gates'
import type { KeybindingOverrides } from '../../../../../shared/keybindings/types'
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
