import { describe, expect, it } from 'vitest'
import type { MultiRepoFileChange } from '../../../../../../shared/project/source-control/multi-repo-source-control-types'
import {
  buildFixPushFailurePrompt,
  buildFixRejectedPushPrompt
} from '../../../../../../shared/source-control/recovery/source-control-push-failure'
import {
  dropRepoActionFailure,
  projectTaskFolderActionFailure,
  recordActionFailure,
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

describe('projectTaskFolderActionFailure', () => {
  it('projects only failures visible in the All tab or the failed repository tab', () => {
    expect(projectTaskFolderActionFailure(twoCommitFailures, `${ROOT}/web`, ROOT)).toBeNull()
    expect(projectTaskFolderActionFailure(null, 'all', ROOT)).toBeNull()
    const scoped = projectTaskFolderActionFailure(twoCommitFailures, API, ROOT)
    expect(scoped?.detailText).toContain('api output')
    expect(scoped?.detailText).not.toContain('app output')
  })

  it('sets recoveryCwd to the failed repository, or the task folder when several failed', () => {
    expect(projectTaskFolderActionFailure(twoCommitFailures, APP, ROOT)?.recoveryCwd).toBe(APP)
    const single = failure('commit', twoCommitFailures.repositories.slice(1))
    expect(projectTaskFolderActionFailure(single, 'all', ROOT)?.recoveryCwd).toBe(API)
    expect(projectTaskFolderActionFailure(twoCommitFailures, 'all', ROOT)?.recoveryCwd).toBe(ROOT)
  })

  it('groups several failures with every repository output, checkout and file', () => {
    const notice = projectTaskFolderActionFailure(twoCommitFailures, 'all', ROOT)
    expect(notice?.summary.split('\n')).toHaveLength(2)
    expect(notice?.detailText).toMatch(/app[\s\S]*app output[\s\S]*api[\s\S]*api output/)
    expect(notice?.hasDetails).toBe(true)
    expect(notice?.prompt).toContain(JSON.stringify(APP))
    expect(notice?.prompt).toContain(JSON.stringify(API))
    expect(notice?.prompt).toContain('"app/src/a.ts"')
    expect(projectTaskFolderActionFailure(twoCommitFailures, APP, ROOT)?.prompt).toContain(
      '"src/a.ts"'
    )
  })

  it('strips ANSI escapes from the detail text', () => {
    const notice = projectTaskFolderActionFailure(
      failure('commit', [repo('app', '\u001b[31merror:\u001b[0m lint failed')]),
      APP,
      ROOT
    )
    expect(notice?.detailText).toBe('error: lint failed')
  })

  it('offers details for a single-line error the narrow card would clip', () => {
    const line = `fatal: unable to access remote: ${'x'.repeat(40)}`
    const notice = projectTaskFolderActionFailure(failure('push', [repo('app', line)]), APP, ROOT)
    expect(notice?.hasDetails).toBe(true)
  })

  it('selects the hook prompt only for hook push failures', () => {
    const rejected = '! [rejected] feat/x -> feat/x (fetch first)\nerror: failed to push some refs'
    const hook = 'lint-staged failed\nerror: failed to push some refs'
    for (const [message, build] of [
      [rejected, buildFixRejectedPushPrompt],
      [hook, buildFixPushFailurePrompt]
    ] as const) {
      const notice = projectTaskFolderActionFailure(
        failure('push', [repo('app', message)]),
        APP,
        ROOT
      )
      expect(notice?.prompt).toBe(
        build({
          summary: notice?.summary ?? '',
          error: notice?.detailText ?? '',
          entries: [],
          worktreePath: APP,
          branchName: 'feat/x'
        })
      )
    }
  })

  it('summarizes a rejected push by its rejection, not the remote banner', () => {
    const rejected = failure('push', [
      repo('app', 'To github.com:acme/app.git\n ! [rejected] feat/x -> feat/x (fetch first)')
    ])
    expect(projectTaskFolderActionFailure(rejected, APP, ROOT)?.summary).toBe(
      '! [rejected] feat/x -> feat/x (fetch first)'
    )
  })
})

describe('recordActionFailure', () => {
  it('keeps the tab when a failure is visible there', () => {
    expect(recordActionFailure('all', twoCommitFailures).scope).toBeUndefined()
    expect(recordActionFailure(API, twoCommitFailures).scope).toBeUndefined()
  })

  it('moves off a tab where the failure would be hidden', () => {
    const single = failure('push', [repo('app', 'error: failed')])
    expect(recordActionFailure(`${ROOT}/web`, single)).toEqual({
      actionFailure: single,
      scope: APP
    })
    expect(recordActionFailure(`${ROOT}/web`, twoCommitFailures).scope).toBe('all')
  })
})

describe('dropRepoActionFailure', () => {
  it('clears only the retried repository', () => {
    expect(
      dropRepoActionFailure(twoCommitFailures, APP)?.repositories.map((r) => r.rootPath)
    ).toEqual([API])
    expect(dropRepoActionFailure(failure('commit', [repo('app', 'x')]), APP)).toBeNull()
    expect(dropRepoActionFailure(null, APP)).toBeNull()
  })
})
