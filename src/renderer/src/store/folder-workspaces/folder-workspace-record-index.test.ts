import { expect, it } from 'vitest'
import { resolveQualifiedIndexedFolderWorkspace as resolve } from './folder-workspace-record-index'

it('preserves conflicting group copies and rechecks inherited ownership after group replacement', () => {
  const group = { id: 'root', connectionId: 'first' }
  const state = {
    folderWorkspaces: [{ id: 'home', projectGroupId: 'root' }],
    projectGroups: [group, { ...group, connectionId: 'second' }]
  }
  expect(resolve(state, 'home').kind).toBe('ambiguous')
  expect(resolve({ ...state, projectGroups: [group] }, 'home')).toMatchObject({
    kind: 'selected',
    value: { hostId: 'ssh:first' }
  })
})

it('includes descendant repos outside the home path and rechecks ambiguity on repo replacement', () => {
  const state = {
    folderWorkspaces: [{ id: 'home', projectGroupId: 'root', folderPath: '/home' }],
    projectGroups: [{ id: 'root' }, { id: 'child', parentGroupId: 'root' }],
    repos: [{ projectGroupId: 'child', path: '/outside', connectionId: 'remote' }]
  }
  expect(resolve(state, 'home')).toMatchObject({
    kind: 'selected',
    value: { hostId: 'ssh:remote' }
  })
  expect(
    resolve({ ...state, repos: [...state.repos, { projectGroupId: 'child' }] }, 'home').kind
  ).toBe('ambiguous')
})
