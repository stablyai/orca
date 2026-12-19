import { expect, it } from 'vitest'
import { createEditorTabsStore } from '../editor-slice-test-harness'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { GitStatusResult } from '../../../../../../shared/git/status/git-status-types'

it('updates the accepted snapshot owner even when status rows are unchanged', () => {
  const store = createEditorTabsStore()
  const id = 'workspace-fixture'
  const status: GitStatusResult = {
    entries: [{ path: 'fixture.txt', status: 'modified', area: 'unstaged' }],
    conflictOperation: 'unknown'
  }
  const remote = toRuntimeExecutionHostId('fixture-host')
  const setStatus = store.getState().setGitStatus
  setStatus(id, status, remote)
  const rows = store.getState().gitStatusByWorktree[id]
  expect(store.getState().gitStatusOwnerByWorktree[id]).toBe(remote)
  setStatus(id, status, LOCAL_EXECUTION_HOST_ID)
  expect(store.getState().gitStatusByWorktree[id]).toBe(rows)
  expect(store.getState().gitStatusOwnerByWorktree[id]).toBe(LOCAL_EXECUTION_HOST_ID)
  setStatus(id, status, null)
  expect(store.getState().gitStatusByWorktree[id]).toBe(rows)
  expect(store.getState().gitStatusOwnerByWorktree[id]).toBeUndefined()
})
