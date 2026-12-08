import { mkdtempSync, mkdirSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { Store } from '../../../persistence/loading-store/store'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import { resolveTaskFolderMemberPath } from './task-folder-member-path'

let tempDir: string
let memberPath: string

beforeEach(() => {
  tempDir = realpathSync(mkdtempSync(join(tmpdir(), 'orca-task-folder-root-')))
  memberPath = join(tempDir, 'backend')
  mkdirSync(memberPath)
})

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true })
})

function fixture(): Pick<Store, 'getWorktreeMetaForHost'> {
  const meta: WorktreeMeta = {
    displayName: 'Fixture',
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    taskFolderRoot: tempDir,
    taskFolderMembers: [
      {
        memberId: 'backend',
        displayName: 'backend',
        kind: 'git',
        sourcePath: memberPath,
        checkoutPath: memberPath,
        relativePath: 'backend'
      }
    ]
  }
  return {
    getWorktreeMetaForHost: (worktreeId) => (worktreeId === 'task-folder' ? meta : undefined)
  }
}

it('resolves only a member checkout recorded in the named task folder', async () => {
  const store = fixture()
  await expect(resolveTaskFolderMemberPath(store, 'task-folder', memberPath)).resolves.toBe(
    memberPath
  )
  await expect(
    resolveTaskFolderMemberPath(store, 'other-task', memberPath)
  ).resolves.toBeUndefined()

  const otherPath = join(tempDir, 'frontend')
  mkdirSync(otherPath)
  await expect(resolveTaskFolderMemberPath(store, 'task-folder', otherPath)).resolves.toBeNull()
})
