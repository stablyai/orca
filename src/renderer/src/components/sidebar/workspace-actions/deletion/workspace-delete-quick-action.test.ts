import { describe, expect, it } from 'vitest'
import { canShowWorkspaceDeleteQuickAction } from './workspace-delete-quick-action'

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
