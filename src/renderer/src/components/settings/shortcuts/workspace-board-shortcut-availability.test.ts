import { describe, expect, it } from 'vitest'
import { buildShortcutDefinitionCatalog } from './shortcut-definition-catalog'
import { getShortcutsPaneSearchEntries } from './shortcuts-search'

function catalogIds(workspaceBoardAvailable: boolean | undefined): string[] {
  return buildShortcutDefinitionCatalog({
    disabledTuiAgents: [],
    pluginCommands: [],
    keybindings: {},
    platform: 'darwin',
    missionControlConflictMessage: '',
    floatingWorkspaceShortcutsActive: false,
    workspaceBoardAvailable
  }).definitions.map((definition) => definition.id)
}

function searchFindsBoard(includeWorkspaceBoard: boolean | undefined): boolean {
  return getShortcutsPaneSearchEntries({ includeWorkspaceBoard }).some((entry) =>
    entry.title.toLowerCase().includes('workspace board')
  )
}

describe('Workspace board shortcut availability', () => {
  it('lists and finds the board shortcut only where the board exists', () => {
    expect(catalogIds(true)).toContain('workspace.openBoard')
    expect(catalogIds(undefined)).toContain('workspace.openBoard')
    expect(catalogIds(false)).not.toContain('workspace.openBoard')
    expect(searchFindsBoard(true)).toBe(true)
    expect(searchFindsBoard(undefined)).toBe(true)
    expect(searchFindsBoard(false)).toBe(false)
  })
})
