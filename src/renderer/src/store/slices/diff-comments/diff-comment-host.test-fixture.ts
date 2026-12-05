import { vi } from 'vitest'
import type { DiffComment } from '../../../../../shared/file-review/diff-comment-types'
import type { DiffCommentBaseMutation } from '../../../../../shared/file-review/diff-comment-mutation'
import { applyDiffCommentWrite } from '../../../../../shared/file-review/diff-comment-mutation'
import type { FolderDiffCommentMergeRequest } from '../../../../../shared/file-review/folder-diff-comment-merge'
import { mergeFolderDiffCommentsOnHost } from '../../../../../shared/file-review/folder-diff-comment-merge-operation'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../shared/worktree/types'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import '../../../../../shared/execution-host/execution-host'
import { createTestStore } from '../../testing/app-store-test-fixture'
import type { DiffCommentOwner } from './diff-comment-owner'
import { installDiffCommentFailureOwnerRetirement } from './diff-comment-failure-owners'

type Updates = { diffComments?: DiffComment[] } & DiffCommentBaseMutation

// A host on this computer: it keeps its own list and answers each write with it.
export const host: {
  notes: DiffComment[]
  // Older host: drops the cleanup field it does not know, as a stripping parser would.
  ignoresCleanup: boolean
  gate: ((updates: Updates) => Promise<void>) | null
  // The next write lands, then its answer is lost.
  dropNextAck: boolean
  // Folders in the catalog besides the one whose notes `notes` holds.
  otherFolders: FolderWorkspace[]
} = { notes: [], ignoresCleanup: false, gate: null, dropNextAck: false, otherFolders: [] }

async function applyWrite(updates: Updates): Promise<void> {
  await host.gate?.(updates)
  const applied = host.ignoresCleanup
    ? { ...updates, deliveredDiffCommentSnapshots: undefined }
    : updates
  host.notes = applyDiffCommentWrite(host.notes, applied) ?? host.notes
  if (host.dropNextAck) {
    host.dropNextAck = false
    throw new Error('Connection lost after the write landed')
  }
}

export const updateMeta = vi.fn(async ({ updates }: { updates: Updates }) => {
  await applyWrite(updates)
  return { diffComments: host.notes }
})

const FOLDER_ID = 'folder-1'
export const FOLDER_KEY = folderWorkspaceKey(FOLDER_ID)
export const FOLDER_OWNER: DiffCommentOwner = {
  kind: 'folder',
  worktreeId: FOLDER_KEY,
  executionHostId: 'local',
  runtimeEnvironmentId: null
}

export function folder(diffComments: DiffComment[], id = FOLDER_ID): FolderWorkspace {
  return {
    id,
    projectGroupId: 'group-1',
    name: id,
    folderPath: `/work/${id}`,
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

const folderRows = () => [folder(host.notes), ...host.otherFolders]

export const folderWorkspaces = {
  update: vi.fn(async ({ updates }: { updates: Updates }) => {
    await applyWrite(updates)
    return folder(host.notes)
  }),
  get: vi.fn(async ({ folderWorkspaceId }: { folderWorkspaceId: string }) =>
    folderWorkspaceId === FOLDER_ID ? folder(host.notes) : null
  ),
  list: vi.fn(async () => folderRows()),
  mergeDiffComments: vi.fn(async (request: FolderDiffCommentMergeRequest) =>
    mergeFolderDiffCommentsOnHost(
      {
        rows: folderRows,
        visibleRows: folderRows,
        assertWritable: () => {},
        update: (id, updates) => {
          if (id !== FOLDER_ID) {
            return null
          }
          host.notes = applyDiffCommentWrite(host.notes, updates) ?? host.notes
          return folder(host.notes)
        },
        notify: () => {}
      },
      request
    )
  )
}
vi.stubGlobal('window', {
  api: { worktrees: { updateMeta }, folderWorkspaces, ui: { set: vi.fn() } }
})

const REPO = 'repo-1'
export const WT = `${REPO}::/work/sample`
export const OWNER: DiffCommentOwner = {
  kind: 'worktree',
  worktreeId: WT,
  authority: { endpoint: { kind: 'self' }, at: 'local' }
}

export function note(id: string, body = `Sample note ${id}`, worktreeId: string = WT): DiffComment {
  return {
    id,
    worktreeId,
    filePath: 'sample.ts',
    lineNumber: 1,
    body,
    createdAt: 1,
    side: 'modified'
  }
}

function worktree(diffComments: DiffComment[]): Worktree {
  return {
    id: WT,
    repoId: REPO,
    path: '/work/sample',
    head: 'abc',
    branch: 'refs/heads/sample',
    isBare: false,
    isMainWorktree: false,
    displayName: 'sample',
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    hostId: 'local',
    diffComments
  }
}

export function createStore(notes: DiffComment[]) {
  host.notes = notes
  const repo: Repo = {
    id: REPO,
    path: '/work/repo',
    displayName: 'repo',
    badgeColor: '#000',
    addedAt: 0,
    executionHostId: 'local'
  }
  const store = createTestStore()
  store.setState({ repos: [repo], worktreesByRepo: { [REPO]: [worktree(notes)] } })
  return store
}

export const shown = (store: ReturnType<typeof createStore>): DiffComment[] =>
  store.getState().getDiffComments(WT)

export const cleanupCalls = (): number =>
  updateMeta.mock.calls.filter(([args]) => args.updates.deliveredDiffCommentSnapshots).length

export function createFolderStore(notes: DiffComment[]) {
  host.notes = notes
  const store = createTestStore()
  installDiffCommentFailureOwnerRetirement(store)
  store.setState({ folderWorkspaces: [folder(notes), ...host.otherFolders] })
  return store
}
