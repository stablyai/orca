// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest'
import { readMemberPreferences, saveMemberPreferences } from './composer-member-preferences'

const key = 'workspace-members-test'

afterEach(() => {
  localStorage.removeItem(key)
})

it('keeps only current members and their branch overrides, with a required anchor', () => {
  saveMemberPreferences(key, {
    selectedGitMemberIds: ['api', 'old'],
    memberBaseBranches: { api: 'refs/remotes/origin/develop', old: 'main' },
    expanded: true
  })
  expect(readMemberPreferences(key, ['root', 'api', 'new'], 'root')).toEqual({
    selectedGitMemberIds: ['root', 'api'],
    memberBaseBranches: { api: 'refs/remotes/origin/develop' },
    expanded: true
  })
})

it('persists the initial selection so a replacement repository requires opt-in', () => {
  const initial = readMemberPreferences(key, ['api', 'web'])
  saveMemberPreferences(key, { ...initial, expanded: true })
  expect(readMemberPreferences(key, ['web', 'new']).selectedGitMemberIds).toEqual(['web'])
})

it('keeps an empty selection when only one unselected repository remains', () => {
  saveMemberPreferences(key, { selectedGitMemberIds: ['old'], expanded: false })
  const restored = readMemberPreferences(key, ['api'])
  expect(restored.selectedGitMemberIds).toEqual([])
  expect(restored.expanded).toBe(true)
  saveMemberPreferences(key, restored)
  expect(readMemberPreferences(key, ['api', 'web']).selectedGitMemberIds).toEqual([])
})

it('keeps the native single-repo default but restores the anchor of a former multi-repo project', () => {
  const readSingle = () => readMemberPreferences(key, ['root'], 'root', 'native')
  expect(readSingle().selectedGitMemberIds).toBeUndefined()
  saveMemberPreferences(key, {
    expanded: true,
    selectedGitMemberIds: ['root', 'other'],
    memberBaseBranches: { root: 'develop', other: 'main' }
  })
  expect(readSingle()).toEqual({
    expanded: true,
    selectedGitMemberIds: ['root'],
    memberBaseBranches: { root: 'develop' }
  })
})
