import { expect, it } from 'vitest'
import {
  selectHostWorkspaceListState,
  type HostWorkspaceListStateInput
} from './host-workspace-list-state'

it('loads an empty hosted list during the dial before any catalog query starts', () => {
  const pending: HostWorkspaceListStateInput = {
    connState: 'connecting',
    connectionVerdict: { kind: 'normal', label: 'Connecting', dialing: true },
    worktreesLoaded: false,
    displayCount: 0,
    sectionCount: 0,
    catalogError: null,
    fetching: false,
    allowEmpty: false
  }
  expect(selectHostWorkspaceListState(pending)).toBe('loading')
  expect(selectHostWorkspaceListState({ ...pending, displayCount: 1 })).toBeNull()
  expect(
    selectHostWorkspaceListState({
      ...pending,
      connState: 'reconnecting',
      connectionVerdict: { kind: 'warning', label: 'Offline' }
    })
  ).toBe('unreachable')
  expect(
    selectHostWorkspaceListState({
      ...pending,
      connState: 'connected',
      connectionVerdict: { kind: 'normal', label: 'Connected' },
      worktreesLoaded: true,
      allowEmpty: true
    })
  ).toBe('empty')
})
