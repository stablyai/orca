import { describe, expect, it } from 'vitest'
import { windowSaveWithoutPersonWorkspaces } from './window-save-person-workspaces'

const VIEW = 'person:home-1:bot-1:acct-p'

describe('a window save naming a teammate workspace', () => {
  it('keeps every own entry and drops each record entry keyed by the person workspace', () => {
    const save = {
      activeWorktreeId: 'folder:home-1',
      tabsByWorktree: { 'folder:home-1': [{ id: 't1' }], [VIEW]: [{ id: 't2' }] },
      layoutByWorktree: { [VIEW]: { root: null } },
      activeTabIdByWorktree: { 'folder:home-1': 't1' },
      openFilesByWorktree: {}
    }
    expect(windowSaveWithoutPersonWorkspaces(save)).toEqual({
      activeWorktreeId: 'folder:home-1',
      tabsByWorktree: { 'folder:home-1': [{ id: 't1' }] },
      layoutByWorktree: {},
      activeTabIdByWorktree: { 'folder:home-1': 't1' },
      openFilesByWorktree: {}
    })
    const own = { tabsByWorktree: { 'folder:home-1': [] } }
    expect(windowSaveWithoutPersonWorkspaces(own)).toBe(own)
  })

  it('normalizes scalar activeWorktreeId and activeWorkspaceKey when a person key arrives', () => {
    const save = {
      activeWorktreeId: VIEW,
      activeWorkspaceKey: VIEW,
      activeTabId: 'teammate-tab-1',
      activeTabIdByWorktree: { 'folder:home-1': 'owner-tab-1', [VIEW]: 'teammate-tab-1' }
    }
    expect(windowSaveWithoutPersonWorkspaces(save)).toEqual({
      activeWorktreeId: 'folder:home-1',
      activeWorkspaceKey: 'folder:home-1',
      activeTabId: 'owner-tab-1',
      activeTabIdByWorktree: { 'folder:home-1': 'owner-tab-1' }
    })
  })
})
