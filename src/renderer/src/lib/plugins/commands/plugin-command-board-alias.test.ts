import { describe, expect, it } from 'vitest'
import { shadowedKeybindingTitles } from '@/components/plugins/presentation/plugin-keybinding-conflicts'
import {
  boardAwareInactiveActionIds,
  isPluginCommandUnavailableBoardAlias
} from './plugin-command-board-alias'

describe('plugin board aliases', () => {
  const boardAlias = { handler: { type: 'built-in' as const, action: 'workspace.openBoard' } }

  it('goes dark only for a built-in board alias in a profile without the board', () => {
    expect(isPluginCommandUnavailableBoardAlias(boardAlias, false)).toBe(true)
    expect(isPluginCommandUnavailableBoardAlias(boardAlias, true)).toBe(false)
    expect(
      isPluginCommandUnavailableBoardAlias(
        { handler: { type: 'built-in', action: 'workspace.rename' } },
        false
      )
    ).toBe(false)
    // Worker commands, even ones replacing the board, keep running.
    expect(isPluginCommandUnavailableBoardAlias({ handler: { type: 'worker' } }, false)).toBe(false)
  })

  it('does not report a saved board chord as replaced in a profile without the board', () => {
    const overrides = { 'workspace.openBoard': ['Mod+Alt+J'] }
    const replaced = (available: boolean): string[] =>
      shadowedKeybindingTitles(
        'Mod+Alt+J',
        'darwin',
        overrides,
        boardAwareInactiveActionIds(true, available)
      )
    expect(replaced(true)).toHaveLength(1)
    expect(replaced(false)).toEqual([])
  })
})
