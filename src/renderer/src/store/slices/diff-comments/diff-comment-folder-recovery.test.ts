import { describe, expect, it, vi } from 'vitest'
import type { DiffComment } from '../../../../../shared/file-review/diff-comment-types'
import type { DiffCommentBaseMutation } from '../../../../../shared/file-review/diff-comment-mutation'
import { applyDiffCommentWrite } from '../../../../../shared/file-review/diff-comment-mutation'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { createTestStore } from '../../testing/app-store-test-fixture'
import type { DiffCommentOwner } from './diff-comment-owner'

vi.mock('sonner', () => ({
  toast: { info: vi.fn(), success: vi.fn(), error: vi.fn(), dismiss: vi.fn() }
}))

type Updates = { diffComments?: DiffComment[] } & DiffCommentBaseMutation

const FOLDER_ID = 'folder-1'
const KEY = folderWorkspaceKey(FOLDER_ID)
const OWNER: DiffCommentOwner = {
  kind: 'folder',
  worktreeId: KEY,
  executionHostId: 'local',
  runtimeEnvironmentId: null
}

function note(id: string, body = `Sample note ${id}`): DiffComment {
  return {
    id,
    worktreeId: KEY,
    filePath: 'sample.ts',
    lineNumber: 1,
    body,
    createdAt: 1,
    side: 'modified'
  }
}

function folder(diffComments: DiffComment[]): FolderWorkspace {
  return {
    id: FOLDER_ID,
    projectGroupId: 'group-1',
    name: 'sample',
    folderPath: '/work/sample',
    executionHostId: 'local',
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    createdAt: 0,
    updatedAt: 0,
    diffComments
  }
}

// The folder catalog on this computer: it applies each write as the real host does.
const host: { notes: DiffComment[]; dropNextAck: boolean } = { notes: [], dropNextAck: false }
vi.stubGlobal('window', {
  api: {
    folderWorkspaces: {
      update: vi.fn(async ({ updates }: { updates: Updates }) => {
        host.notes = applyDiffCommentWrite(host.notes, updates) ?? host.notes
        if (host.dropNextAck) {
          host.dropNextAck = false
          throw new Error('Connection lost after the write landed')
        }
        return folder(host.notes)
      }),
      list: vi.fn(async () => [folder(host.notes)])
    },
    ui: { set: vi.fn() }
  }
})

describe('folder review notes after a write that landed without an answer', () => {
  it("keeps another client's note when this copy saves again", async () => {
    const a = note('a')
    host.notes = [a]
    const store = createTestStore()
    store.setState({ folderWorkspaces: [folder([a])] })

    host.dropNextAck = true
    await expect(store.getState().updateDiffComment(OWNER, 'a', 'First edit')).resolves.toBe(false)
    expect(host.notes.map((n) => n.body)).toEqual(['First edit'])

    // A peer adds its own note with a correct base.
    host.notes = [...host.notes, note('b')]

    await expect(store.getState().updateDiffComment(OWNER, 'a', 'Second edit')).resolves.toBe(true)
    expect(host.notes.map((n) => [n.id, n.body])).toEqual([
      ['a', 'Second edit'],
      ['b', 'Sample note b']
    ])
  })
})
