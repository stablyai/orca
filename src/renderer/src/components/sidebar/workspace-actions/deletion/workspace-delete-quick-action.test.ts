import { describe, expect, it } from 'vitest'
import {
  canShowWorkspaceDeleteQuickAction,
  deleteModifierPressedAfterKeyDown
} from './workspace-delete-quick-action'

describe('canShowWorkspaceDeleteQuickAction', () => {
  it('stays hidden while the row title is being renamed', () => {
    expect(
      canShowWorkspaceDeleteQuickAction({
        deleteModifierPressed: true,
        isDeleting: false,
        isMainWorktree: false,
        isRuntimeUnreachable: false,
        isRenaming: true
      })
    ).toBe(false)
  })
})

describe('deleteModifierPressedAfterKeyDown', () => {
  it('hides delete once Option edits text, until Option is pressed again', () => {
    const keys = ['Alt', 'Shift', 'ArrowLeft', 'Shift', 'Process', 'Alt']
    const states: boolean[] = []
    keys.reduce((pressed, key) => {
      const next = deleteModifierPressedAfterKeyDown({ key, altKey: true }, pressed)
      states.push(next)
      return next
    }, false)
    expect(states).toEqual([true, true, false, false, false, true])
  })
})
