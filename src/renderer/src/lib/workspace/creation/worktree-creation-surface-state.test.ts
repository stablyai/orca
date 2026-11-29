import { describe, expect, it } from 'vitest'
import type { AppState } from '@/store/types'
import {
  selectRightSidebarOwnerId,
  selectWorktreeCreationSurfaceShown
} from './worktree-creation-surface-state'

type Entry = AppState['pendingWorktreeCreations'][string]

function entry(patch: Partial<Entry>): Entry {
  return { creationId: 'c1', status: 'creating', loaderVisible: true, ...patch } as Entry
}

function state(
  patch: Partial<
    Pick<
      AppState,
      'activeView' | 'activePendingCreationId' | 'pendingWorktreeCreations' | 'activeWorktreeId'
    >
  > = {}
) {
  return {
    activeView: 'terminal' as AppState['activeView'],
    activePendingCreationId: 'c1',
    pendingWorktreeCreations: { c1: entry({}) },
    activeWorktreeId: 'folder:bot-home',
    ...patch
  }
}

describe('selectRightSidebarOwnerId', () => {
  it('has no owner while the creation surface shows, though the prior workspace stays active', () => {
    expect(selectWorktreeCreationSurfaceShown(state())).toBe(true)
    expect(selectRightSidebarOwnerId(state())).toBeNull()
  })

  it('has no owner while a selected creation shows its error', () => {
    const errored = state({
      pendingWorktreeCreations: { c1: entry({ status: 'error', loaderVisible: false }) }
    })
    expect(selectRightSidebarOwnerId(errored)).toBeNull()
  })

  it('keeps the active workspace as owner outside the creation surface', () => {
    // Instant folder creation never shows its loader.
    expect(
      selectRightSidebarOwnerId(
        state({ pendingWorktreeCreations: { c1: entry({ loaderVisible: false }) } })
      )
    ).toBe('folder:bot-home')
    expect(selectRightSidebarOwnerId(state({ activeView: 'settings' }))).toBe('folder:bot-home')
    expect(selectRightSidebarOwnerId(state({ activePendingCreationId: null }))).toBe(
      'folder:bot-home'
    )
    expect(selectRightSidebarOwnerId(state({ pendingWorktreeCreations: {} }))).toBe(
      'folder:bot-home'
    )
  })

  it('reads narrowed states that omit the creation fields as no creation', () => {
    expect(selectWorktreeCreationSurfaceShown({})).toBe(false)
    expect(selectRightSidebarOwnerId({ activeWorktreeId: 'wt-1' })).toBe('wt-1')
  })
})
