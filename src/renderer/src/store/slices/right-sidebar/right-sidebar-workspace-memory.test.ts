import { describe, expect, it } from 'vitest'
import type { RightSidebarWorkspaceState } from '#shared/ui-chrome/right-sidebar-workspace-state'
import { switchRightSidebarWorkspaceState } from './right-sidebar-workspace-memory'

type SwitchState = Parameters<typeof switchRightSidebarWorkspaceState>[0]

function state(overrides: Partial<SwitchState> = {}): SwitchState {
  return {
    activeWorktreeId: 'wt-a',
    rightSidebarOpen: true,
    rightSidebarTab: 'explorer',
    rightSidebarWidth: 360,
    rightSidebarOpenBeforeBots: null,
    rightSidebarStateByWorktree: {},
    rightSidebarStatePerWorkspace: true,
    ...overrides
  }
}

describe('switchRightSidebarWorkspaceState', () => {
  it('changes nothing while the setting is off', () => {
    const saved: RightSidebarWorkspaceState = { open: false, tab: 'vault', width: 300 }
    expect(
      switchRightSidebarWorkspaceState(
        state({
          rightSidebarStatePerWorkspace: false,
          rightSidebarStateByWorktree: { 'wt-b': saved }
        }),
        'wt-b'
      )
    ).toEqual({})
  })

  it('changes nothing when the active workspace does not change', () => {
    expect(switchRightSidebarWorkspaceState(state(), 'wt-a')).toEqual({})
  })

  it('saves the outgoing panel and restores the incoming one', () => {
    const patch = switchRightSidebarWorkspaceState(
      state({
        activeWorktreeId: 'wt-a',
        rightSidebarOpen: true,
        rightSidebarTab: 'source-control',
        rightSidebarWidth: 400,
        rightSidebarStateByWorktree: {
          'wt-b': { open: false, tab: 'vault', width: 300 }
        }
      }),
      'wt-b'
    )
    expect(patch).toEqual({
      rightSidebarStateByWorktree: {
        'wt-b': { open: false, tab: 'vault', width: 300 },
        'wt-a': { open: true, tab: 'source-control', width: 400 }
      },
      rightSidebarOpen: false,
      rightSidebarTab: 'vault',
      rightSidebarExplorerView: 'files',
      rightSidebarWidth: 300
    })
    expect(Object.keys(patch)).not.toContain('rightSidebarRouteRequestId')
  })

  it('keeps the current panel for a workspace with no saved state', () => {
    const patch = switchRightSidebarWorkspaceState(
      state({ activeWorktreeId: 'wt-a', rightSidebarOpen: false, rightSidebarTab: 'vault' }),
      'wt-b'
    )
    expect(patch).toEqual({
      rightSidebarStateByWorktree: {
        'wt-a': { open: false, tab: 'vault', width: 360 }
      }
    })
  })

  it('does not rewrite the map when the outgoing panel is already saved', () => {
    const saved: RightSidebarWorkspaceState = {
      open: true,
      tab: 'explorer',
      width: 360
    }
    expect(
      switchRightSidebarWorkspaceState(
        state({ rightSidebarStateByWorktree: { 'wt-a': saved } }),
        'wt-b'
      )
    ).toEqual({})
  })

  it('restores a partial saved state without touching the missing parts', () => {
    const patch = switchRightSidebarWorkspaceState(
      state({
        activeWorktreeId: 'wt-a',
        rightSidebarTab: 'source-control',
        rightSidebarWidth: 500,
        rightSidebarStateByWorktree: { 'wt-b': { open: true } }
      }),
      'wt-b'
    )
    expect(patch.rightSidebarOpen).toBe(true)
    expect(patch).not.toHaveProperty('rightSidebarTab')
    expect(patch).not.toHaveProperty('rightSidebarWidth')
  })

  it('maps a legacy search tab to the Files view on restore', () => {
    const patch = switchRightSidebarWorkspaceState(
      state({
        rightSidebarStateByWorktree: { 'wt-b': { open: true, tab: 'search' } }
      }),
      'wt-b'
    )
    expect(patch.rightSidebarTab).toBe('explorer')
    expect(patch.rightSidebarExplorerView).toBe('files')
  })

  it('leaves a bot page panel alone and does not save it', () => {
    expect(
      switchRightSidebarWorkspaceState(
        state({
          rightSidebarOpenBeforeBots: true,
          rightSidebarStateByWorktree: { 'wt-b': { open: false } }
        }),
        'wt-c'
      )
    ).toEqual({})
  })

  it('restores the destination when leaving a bot page and hands it over from the bot memory', () => {
    const patch = switchRightSidebarWorkspaceState(
      state({
        rightSidebarOpenBeforeBots: true,
        rightSidebarStateByWorktree: { 'wt-b': { open: false, tab: 'vault', width: 300 } }
      }),
      'wt-b'
    )
    expect(patch).toEqual({
      rightSidebarOpen: false,
      rightSidebarTab: 'vault',
      rightSidebarExplorerView: 'files',
      rightSidebarWidth: 300,
      rightSidebarOpenBeforeBots: null,
      rightSidebarTabBeforeBots: null
    })
  })

  it('skips the destination restore and keeps the pre-bot memory when the destination is another bot page', () => {
    const patch = switchRightSidebarWorkspaceState(
      state({
        rightSidebarOpenBeforeBots: false,
        rightSidebarStateByWorktree: { 'wt-b': { open: true, tab: 'vault', width: 300 } }
      }),
      'wt-b',
      { nextIsBotPage: true }
    )
    expect(patch).toEqual({})
  })

  it('saves the outgoing workspace but does not restore onto a bot destination', () => {
    const patch = switchRightSidebarWorkspaceState(
      state({
        activeWorktreeId: 'wt-a',
        rightSidebarOpen: true,
        rightSidebarTab: 'source-control',
        rightSidebarWidth: 400,
        rightSidebarStateByWorktree: {
          'wt-b': { open: false, tab: 'vault', width: 300 }
        }
      }),
      'wt-b',
      { nextIsBotPage: true }
    )
    expect(patch).toEqual({
      rightSidebarStateByWorktree: {
        'wt-b': { open: false, tab: 'vault', width: 300 },
        'wt-a': { open: true, tab: 'source-control', width: 400 }
      }
    })
  })

  it('keeps the pre-bot tab when the destination saved only its open state', () => {
    const patch = switchRightSidebarWorkspaceState(
      state({
        rightSidebarOpenBeforeBots: true,
        rightSidebarStateByWorktree: { 'wt-b': { open: false } }
      }),
      'wt-b'
    )
    expect(patch).toEqual({ rightSidebarOpen: false, rightSidebarOpenBeforeBots: null })
  })

  it('saves the outgoing workspace without restoring anything when the destination is null', () => {
    const patch = switchRightSidebarWorkspaceState(
      state({
        rightSidebarOpen: false,
        rightSidebarTab: 'vault',
        rightSidebarStateByWorktree: { 'wt-b': { open: false } }
      }),
      null
    )
    expect(patch).toEqual({
      rightSidebarStateByWorktree: {
        'wt-b': { open: false },
        'wt-a': { open: false, tab: 'vault', width: 360 }
      }
    })
  })

  it('does not save a bot page panel when the destination is null', () => {
    expect(
      switchRightSidebarWorkspaceState(state({ rightSidebarOpenBeforeBots: false }), null)
    ).toEqual({})
  })

  it('treats an unreadable saved entry as no saved state', () => {
    const patch = switchRightSidebarWorkspaceState(
      state({
        activeWorktreeId: 'wt-a',
        rightSidebarStateByWorktree: {
          'wt-b': { open: 'yes' } as unknown as RightSidebarWorkspaceState
        }
      }),
      'wt-b'
    )
    expect(patch).toEqual({
      rightSidebarStateByWorktree: {
        'wt-b': { open: 'yes' } as unknown as RightSidebarWorkspaceState,
        'wt-a': { open: true, tab: 'explorer', width: 360 }
      }
    })
  })

  it('restores a saved panel even when no outgoing workspace is active', () => {
    const patch = switchRightSidebarWorkspaceState(
      state({
        activeWorktreeId: '',
        rightSidebarStateByWorktree: { 'wt-b': { open: false, width: 310 } }
      }),
      'wt-b'
    )
    expect(patch).toEqual({
      rightSidebarOpen: false,
      rightSidebarWidth: 310
    })
  })
})
