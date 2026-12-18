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

it('does not silently select every repo when the last selected member disappears', () => {
  saveMemberPreferences(key, { selectedGitMemberIds: ['old'], expanded: false })
  const restored = readMemberPreferences(key, ['api', 'web'])
  expect(restored.selectedGitMemberIds).toEqual([])
  expect(restored.expanded).toBe(true)
  saveMemberPreferences(key, restored)
  expect(readMemberPreferences(key, ['api', 'web']).selectedGitMemberIds).toEqual([])
})
