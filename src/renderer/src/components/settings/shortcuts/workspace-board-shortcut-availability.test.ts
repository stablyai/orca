import { describe, expect, it } from 'vitest'
import { buildShortcutDefinitionCatalog } from './shortcut-definition-catalog'
import { getShortcutsPaneSearchEntries } from './shortcuts-search'
import type { ActivePluginCommand } from '@/store/plugins/catalog/plugin-contribution-catalog'
import { pluginCommandKeybindingActionId } from '../../../../../shared/plugins/contributions/plugin-command-actions'

function pluginCommand(id: string, handler: ActivePluginCommand['handler']): ActivePluginCommand {
  return {
    id,
    title: id,
    context: 'global',
    handler,
    keybindings: [{ key: 'Mod+Alt+K', when: 'global' }],
    pluginKey: 'test-plugin',
    pluginName: 'Test'
  }
}

function catalogIds(
  workspaceBoardAvailable: boolean | undefined,
  pluginCommands: ActivePluginCommand[] = []
): string[] {
  return buildShortcutDefinitionCatalog({
    disabledTuiAgents: [],
    pluginCommands,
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

  it('gives a plugin board alias no row where the board does not exist', () => {
    const boardAlias = pluginCommand('board', { type: 'built-in', action: 'workspace.openBoard' })
    const worker = pluginCommand('worker', { type: 'worker' })
    const aliasId = pluginCommandKeybindingActionId('test-plugin', 'board')
    const workerId = pluginCommandKeybindingActionId('test-plugin', 'worker')
    expect(catalogIds(false, [boardAlias, worker])).not.toContain(aliasId)
    expect(catalogIds(false, [boardAlias, worker])).toContain(workerId)
    expect(catalogIds(true, [boardAlias, worker])).toContain(aliasId)
  })
})
