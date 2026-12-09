import { expect, it } from 'vitest'
import { buildShortcutDefinitionCatalog } from './shortcut-definition-catalog'

function homeWarnings(platform: NodeJS.Platform, bindings: string[]): string[] {
  return (
    buildShortcutDefinitionCatalog({
      disabledTuiAgents: [],
      pluginCommands: [],
      keybindings: { 'botItem.home': bindings },
      platform,
      missionControlConflictMessage: '',
      floatingWorkspaceShortcutsActive: false
    }).conflictByAction.get('botItem.home') ?? []
  )
}

it.each(['darwin', 'linux', 'win32'] as const)(
  'warns about a Home chord reserved by the item composer on %s',
  (platform) => {
    const navigationChord = 'Mod+Alt+Shift+J'
    const composerChord = 'Mod+ArrowLeft'
    const warnings = homeWarnings(platform, [composerChord])

    expect(warnings).toHaveLength(1)
    expect(homeWarnings(platform, [navigationChord])).toEqual([])
    expect(homeWarnings(platform, [navigationChord, composerChord])).toEqual(warnings)
  }
)
