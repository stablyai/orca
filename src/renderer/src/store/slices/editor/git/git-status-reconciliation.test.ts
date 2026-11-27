import { expect, it } from 'vitest'
import type {
  GitStatusEntry,
  GitSubmoduleStatus
} from '../../../../../../shared/git/status/git-status-types'
import { areGitStatusEntriesEqual } from './git-status-reconciliation'

it('treats a gitlink flag flip with the same status letter as a change', () => {
  const flags: GitSubmoduleStatus = {
    commitChanged: false,
    trackedChanges: true,
    untrackedChanges: false
  }
  const gitlink: GitStatusEntry = {
    path: 'modules/widget',
    status: 'modified',
    area: 'unstaged',
    submodule: flags
  }
  expect(areGitStatusEntriesEqual([gitlink], [{ ...gitlink, submodule: { ...flags } }])).toBe(true)
  expect(
    areGitStatusEntriesEqual(
      [gitlink],
      [{ ...gitlink, submodule: { ...flags, commitChanged: true } }]
    )
  ).toBe(false)
})
