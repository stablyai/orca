import { describe, expect, it } from 'vitest'
import { keybindingMatchesAction } from '../../../../../shared/keybindings/matching'
import { matchFloatingWorkspacePanelShortcut } from './floating-workspace-shortcut-policy'

const F2 = { key: 'F2', code: 'F2' }

describe('tab.rename on F2', () => {
  it.each(['darwin', 'linux', 'win32'] as const)(
    'renames from the app but leaves F2 to a focused terminal on %s',
    (platform) => {
      const matches = (context: 'app' | 'terminal'): boolean =>
        keybindingMatchesAction('tab.rename', F2, platform, undefined, {
          context,
          terminalShortcutPolicy: 'orca-first'
        })
      expect(matches('app')).toBe(true)
      expect(matches('terminal')).toBe(false)
    }
  )

  it('leaves F2 to a floating-panel terminal under terminal-first', () => {
    expect(
      matchFloatingWorkspacePanelShortcut(
        { ...F2, target: null },
        'linux',
        undefined,
        { context: 'terminal', terminalShortcutPolicy: 'terminal-first' },
        { context: 'app', terminalShortcutPolicy: 'terminal-first' }
      )
    ).toBeNull()
  })
})
