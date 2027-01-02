import { expect, it } from 'vitest'
import {
  beginWorktreeFolderNameWrite,
  createWorktreeFolderNameDraftState,
  editWorktreeFolderNameDraft,
  settleWorktreeFolderNameWrite,
  syncSavedWorktreeFolderNameDraft
} from './worktree-folder-name-draft'

it('restores the saved value when a write fails and the rejected draft is still shown', () => {
  const state = createWorktreeFolderNameDraftState('{name}{salt}')
  const writeId = beginWorktreeFolderNameWrite(state, '{repo}-{name}')

  expect(settleWorktreeFolderNameWrite(state, writeId, '{repo}-{name}', false)).toBe('{name}{salt}')
  expect(state.draft).toBe('{name}{salt}')
})

it('does not revert when a newer write replaced the failed draft', () => {
  const state = createWorktreeFolderNameDraftState('{name}{salt}')
  const first = beginWorktreeFolderNameWrite(state, '{repo}-{name}')
  const second = beginWorktreeFolderNameWrite(state, '{repo}_{name}')

  expect(settleWorktreeFolderNameWrite(state, first, '{repo}-{name}', false)).toBeNull()
  expect(state.draft).toBe('{repo}_{name}')

  expect(settleWorktreeFolderNameWrite(state, second, '{repo}_{name}', true)).toBeNull()
  expect(state.confirmed).toBe('{repo}_{name}')
})

it('does not wipe an invalid draft while typing when a write fails or echoes back', () => {
  const state = createWorktreeFolderNameDraftState('{name}{salt}')
  const first = beginWorktreeFolderNameWrite(state, '{repo}-{name}')
  editWorktreeFolderNameDraft(state, '{repo}-{name}{')

  expect(syncSavedWorktreeFolderNameDraft(state, '{repo}-{name}')).toBe(false)
  expect(state.draft).toBe('{repo}-{name}{')

  expect(settleWorktreeFolderNameWrite(state, first, '{repo}-{name}', false)).toBeNull()
  expect(state.draft).toBe('{repo}-{name}{')
})

it('restores the last confirmed write when a later write fails before the prop updates', () => {
  const state = createWorktreeFolderNameDraftState('{name}{salt}')
  const first = beginWorktreeFolderNameWrite(state, '{repo}-{name}')
  expect(settleWorktreeFolderNameWrite(state, first, '{repo}-{name}', true)).toBeNull()

  const second = beginWorktreeFolderNameWrite(state, '{repo}_{name}')
  expect(settleWorktreeFolderNameWrite(state, second, '{repo}_{name}', false)).toBe('{repo}-{name}')
})

it('replaces the draft on external reloads', () => {
  const state = createWorktreeFolderNameDraftState('{name}{salt}')
  editWorktreeFolderNameDraft(state, '{unknown}-{name}')

  expect(syncSavedWorktreeFolderNameDraft(state, '{repo}-{name}')).toBe(true)
  expect(state.draft).toBe('{repo}-{name}')
  expect(state.confirmed).toBe('{repo}-{name}')
})
