import { expect, it } from 'vitest'
import type { MultiRepoFileChange } from '../../../../../../shared/project/source-control/multi-repo-source-control-types'
import {
  clearRetriedFailures,
  recordActionFailure,
  projectTaskFolderActionFailure,
  repoActionFailure,
  type TaskFolderActionFailure
} from './task-folder-action-failure'

const ROOT = '/work/task'
const APP = `${ROOT}/app`
const API = `${ROOT}/api`

function repo(name: string, message: string, changes: MultiRepoFileChange[] = []) {
  return repoActionFailure(
    { rootPath: `${ROOT}/${name}`, relativePath: name, displayName: name, branch: 'feat/x' },
    changes,
    message
  )
}

const stagedEdit: MultiRepoFileChange = {
  path: 'src/a.ts',
  indexStatus: 'M',
  worktreeStatus: ' ',
  staged: true,
  unstaged: false,
  untracked: false
}

function failure(
  action: TaskFolderActionFailure['action'],
  repositories: TaskFolderActionFailure['repositories']
): TaskFolderActionFailure {
  return { action, commitMessage: 'feat: sync', repositories }
}

const twoCommitFailures = failure('commit', [
  repo('app', 'husky - pre-commit hook exited with code 1\napp output', [stagedEdit]),
  repo('api', 'error MSB3027: Could not copy App.dll\napi output')
])

it('scrubs embedded URL credentials before retaining hook output or preparing recovery context', () => {
  const item = repo('app', 'fatal: https://user:\x1b[31mexample-secret\x1b[0m@example.org/acme')
  expect(item.message).toBe('fatal: https://example.org/acme')
  expect(projectTaskFolderActionFailure(failure('push', [item]), APP, ROOT)?.prompt).not.toContain(
    'example-secret'
  )
})

it('retains other repositories and other operations when retrying one failure', () => {
  const push = failure('push', [repo('app', 'rejected')])
  const { actionFailures } = recordActionFailure('all', push, [twoCommitFailures])
  const remaining = clearRetriedFailures(actionFailures, 'commit', [APP])
  expect(
    remaining.map((item) => [item.action, item.repositories.map((entry) => entry.rootPath)])
  ).toEqual([
    ['push', [APP]],
    ['commit', [API]]
  ])
  expect(clearRetriedFailures(remaining, 'push', [APP]).map((item) => item.action)).toEqual([
    'commit'
  ])
})
