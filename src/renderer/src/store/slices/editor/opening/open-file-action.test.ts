import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { getDefaultWorkspaceSession } from '#shared/orca-profiles/constants'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '#shared/project/groups/project-group-types'
import { createEditorTabsStore } from '../editor-slice-test-harness'
import {
  buildOwnedEditorFileId,
  findReusableEditorFile,
  mayShareEditorBackingFile
} from '../file-ids/editor-file-ids'
import { buildHydratedEditorSessionState } from '../hydration/hydrated-editor-session-state'
import type { OpenFile } from '../types/open-file'
import type { OpenFileOptions } from '../types/editor-files-slice'

afterEach(() => {
  vi.unstubAllGlobals()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

type TabsStore = ReturnType<typeof createEditorTabsStore>
type EditOverrides = Partial<Omit<OpenFile, 'id' | 'isDirty' | 'filePath' | 'mode'>>

function openEdit(
  store: TabsStore,
  filePath: string,
  overrides: EditOverrides = {},
  options?: OpenFileOptions
): string {
  const result = store.getState().openFile(
    {
      filePath,
      relativePath: filePath,
      worktreeId: 'wt-1',
      language: 'typescript',
      mode: 'edit',
      ...overrides
    },
    options
  )
  expect(typeof result).toBe('string')
  if (typeof result !== 'string') {
    throw new Error('Expected synchronous openFile id')
  }
  return result
}

it('folds local Windows slashes, drive case, UNC server case, and WSL aliases while keeping distinct names apart', () => {
  vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' })
  const store = createEditorTabsStore()

  const driveId = openEdit(store, 'C:\\repo\\src\\app.ts', { relativePath: 'src/app.ts' })
  expect(openEdit(store, 'C:/repo/src/app.ts', { relativePath: 'src/app.ts' })).toBe(driveId)
  expect(openEdit(store, 'c:/repo/src/app.ts', { relativePath: 'src/app.ts' })).toBe(driveId)

  // Outside-project alias preserves the existing tab's path spelling for relativePath too.
  const externalId = openEdit(store, 'C:\\other\\notes.ts')
  expect(openEdit(store, 'C:/other/notes.ts')).toBe(externalId)
  expect(store.getState().openFiles.find((f) => f.id === externalId)?.relativePath).toBe(
    'C:\\other\\notes.ts'
  )

  const uncId = openEdit(store, '\\\\SERVER\\share\\src\\app.ts', { relativePath: 'src/app.ts' })
  expect(openEdit(store, '//server/share/src/app.ts', { relativePath: 'src/app.ts' })).toBe(uncId)
  expect(openEdit(store, '//SERVER/share/src/app.ts', { relativePath: 'src/app.ts' })).toBe(uncId)

  const wslId = openEdit(store, '\\\\wsl$\\Ubuntu\\home\\dev\\app.ts', { relativePath: 'app.ts' })
  expect(
    openEdit(store, '\\\\wsl.localhost\\Ubuntu\\home\\dev\\app.ts', { relativePath: 'app.ts' })
  ).toBe(wslId)

  // Case-sensitive dirs, NTFS NFC/NFD, and POSIX literal backslashes stay distinct.
  openEdit(store, 'C:/repo/src/App.ts', { relativePath: 'src/App.ts' })
  openEdit(store, 'C:/repo/src/caf\u00e9.ts', { relativePath: 'src/caf\u00e9.ts' })
  openEdit(store, 'C:/repo/src/cafe\u0301.ts', { relativePath: 'src/cafe\u0301.ts' })
  openEdit(store, '/posix/a\\b.ts', { relativePath: 'a\\b.ts' })
  openEdit(store, '/posix/a/b.ts', { relativePath: 'a/b.ts' })

  expect(store.getState().openFiles.map((file) => file.filePath)).toEqual([
    'C:\\repo\\src\\app.ts',
    'C:\\other\\notes.ts',
    '\\\\SERVER\\share\\src\\app.ts',
    '\\\\wsl$\\Ubuntu\\home\\dev\\app.ts',
    'C:/repo/src/App.ts',
    'C:/repo/src/caf\u00e9.ts',
    'C:/repo/src/cafe\u0301.ts',
    '/posix/a\\b.ts',
    '/posix/a/b.ts'
  ])
})

it('treats equivalent Windows path spellings as shared backing files without collapsing POSIX or cross-host paths', () => {
  vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' })
  const makeFile = (overrides: Partial<OpenFile> & { filePath: string }): OpenFile => ({
    id: overrides.filePath,
    relativePath: overrides.filePath,
    worktreeId: 'wt-1',
    language: 'markdown',
    isDirty: false,
    mode: 'edit',
    ...overrides
  })

  expect(
    mayShareEditorBackingFile(
      makeFile({ filePath: 'C:\\tmp\\untitled.md' }),
      makeFile({ filePath: 'c:/tmp/untitled.md', worktreeId: 'wt-2' })
    )
  ).toBe(true)
  expect(
    mayShareEditorBackingFile(
      makeFile({ filePath: '//SERVER/share/untitled.md' }),
      makeFile({ filePath: '//server/share/untitled.md', worktreeId: 'wt-2' })
    )
  ).toBe(true)
  expect(
    mayShareEditorBackingFile(
      makeFile({ filePath: '/posix/a\\b.md' }),
      makeFile({ filePath: '/posix/a/b.md', worktreeId: 'wt-2' })
    )
  ).toBe(false)
  expect(
    mayShareEditorBackingFile(
      makeFile({ filePath: 'C:\\tmp\\untitled.md' }),
      makeFile({ filePath: 'C:/tmp/untitled.md', externalSshTargetId: 'ssh-win' })
    )
  ).toBe(true)
  expect(
    mayShareEditorBackingFile(
      makeFile({ filePath: 'C:\\tmp\\untitled.md', externalSshTargetId: 'ssh-a' }),
      makeFile({ filePath: 'C:/tmp/untitled.md', externalSshTargetId: 'ssh-b' })
    )
  ).toBe(false)
})

it('keeps restored dirty local tabs isolated from explicit SSH opens while still reusing local and single-host legacy SSH tabs', () => {
  const groupHomeKey = 'folder:group-home'
  const twinFolderKey = 'folder:twin-folder'
  const sharedPath = '/srv/shared/README.md'
  const soloWorktreeId = 'solo-ssh::/srv/solo'
  const soloPath = '/srv/solo/app.ts'
  const makeGroup = (overrides: Partial<ProjectGroup> & { id: string }): ProjectGroup => ({
    name: overrides.id,
    parentPath: null,
    parentGroupId: null,
    createdFrom: 'manual',
    tabOrder: 0,
    isCollapsed: false,
    color: null,
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  })
  const makeFolder = (
    overrides: Partial<FolderWorkspace> & { id: string; projectGroupId: string; folderPath: string }
  ): FolderWorkspace => ({
    name: overrides.id,
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 100,
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  })

  useAppStore.setState({
    activeWorktreeId: groupHomeKey,
    activeWorkspaceExecutionHostId: 'local',
    projectGroups: [
      makeGroup({ id: 'pg-local', executionHostId: 'local' }),
      makeGroup({ id: 'pg-ssh-a', executionHostId: 'ssh:ssh-a', connectionId: 'ssh-a' })
    ],
    folderWorkspaces: [
      makeFolder({
        id: 'group-home',
        projectGroupId: 'pg-local',
        folderPath: '/Users/yao/bot-group',
        executionHostId: 'local'
      }),
      makeFolder({
        id: 'twin-folder',
        projectGroupId: 'pg-local',
        folderPath: '/srv/shared',
        executionHostId: 'local'
      }),
      makeFolder({
        id: 'twin-folder',
        projectGroupId: 'pg-ssh-a',
        folderPath: '/srv/shared',
        executionHostId: 'ssh:ssh-a',
        connectionId: 'ssh-a'
      })
    ],
    repos: [
      {
        id: 'solo-ssh',
        path: '/srv/solo',
        displayName: 'solo-ssh',
        badgeColor: '#3b82f6',
        addedAt: 1,
        executionHostId: 'ssh:box',
        connectionId: 'box'
      }
    ],
    worktreesByRepo: {
      'solo-ssh': [
        makeWorktree({
          id: soloWorktreeId,
          repoId: 'solo-ssh',
          path: '/srv/solo',
          hostId: 'ssh:box'
        })
      ]
    }
  })

  const hydrated = buildHydratedEditorSessionState(
    {
      ...getDefaultWorkspaceSession(),
      openFilesByWorktree: {
        [twinFolderKey]: [
          {
            filePath: sharedPath,
            relativePath: 'README.md',
            worktreeId: twinFolderKey,
            language: 'markdown',
            dirtyDraftContent: 'unsaved local edit'
          }
        ],
        [soloWorktreeId]: [
          {
            filePath: soloPath,
            relativePath: 'app.ts',
            worktreeId: soloWorktreeId,
            language: 'typescript',
            dirtyDraftContent: 'unsaved solo ssh edit'
          }
        ]
      }
    },
    new Set([twinFolderKey, soloWorktreeId, groupHomeKey]),
    groupHomeKey
  ).state

  useAppStore.setState({
    openFiles: hydrated.openFiles,
    editorDrafts: hydrated.editorDrafts
  })

  const restoredLocal = useAppStore
    .getState()
    .openFiles.find((file) => file.worktreeId === twinFolderKey)
  expect(restoredLocal?.id).toBe(sharedPath)
  expect(restoredLocal?.isDirty).toBe(true)
  expect(restoredLocal?.executionHostId).toBeUndefined()
  expect(restoredLocal?.operationProvenance).toBeUndefined()

  // Missing host evidence on the restored local tab must never match an explicit SSH open.
  expect(
    findReusableEditorFile(
      useAppStore.getState(),
      {
        filePath: sharedPath,
        worktreeId: twinFolderKey,
        runtimeEnvironmentId: null
      },
      null,
      ['edit'],
      { executionHostId: 'ssh:ssh-a' }
    )
  ).toBeUndefined()

  const sshId = useAppStore.getState().openFile(
    {
      filePath: sharedPath,
      relativePath: 'README.md',
      worktreeId: twinFolderKey,
      runtimeEnvironmentId: null,
      language: 'markdown',
      mode: 'edit'
    },
    { placementWorkspaceId: groupHomeKey, executionHostId: 'ssh:ssh-a' }
  )
  expect(sshId).toBe(buildOwnedEditorFileId(sharedPath, twinFolderKey, null, 'ssh:ssh-a'))

  const afterSshOpen = useAppStore.getState()
  const localAfter = afterSshOpen.openFiles.find((file) => file.id === sharedPath)
  const sshAfter = afterSshOpen.openFiles.find((file) => file.id === sshId)
  expect(localAfter?.isDirty).toBe(true)
  expect(localAfter?.executionHostId).toBeUndefined()
  expect(localAfter?.operationProvenance).toBeUndefined()
  expect(afterSshOpen.editorDrafts[sharedPath]).toBe('unsaved local edit')
  expect(sshAfter?.isDirty).toBe(false)
  expect(sshAfter?.executionHostId).toBe('ssh:ssh-a')
  expect(sshAfter?.operationProvenance?.generation.route.executionHostId).toBe('ssh:ssh-a')

  // Reopening the twin locally still reuses the restored dirty local tab.
  const localReopenId = useAppStore.getState().openFile(
    {
      filePath: sharedPath,
      relativePath: 'README.md',
      worktreeId: twinFolderKey,
      runtimeEnvironmentId: null,
      language: 'markdown',
      mode: 'edit'
    },
    { executionHostId: 'local' }
  )
  expect(localReopenId).toBe(sharedPath)
  expect(useAppStore.getState().editorDrafts[sharedPath]).toBe('unsaved local edit')

  // A legacy single-host SSH tab without persisted executionHostId resolves its catalog host for reuse.
  const soloReopenId = useAppStore.getState().openFile(
    {
      filePath: soloPath,
      relativePath: 'app.ts',
      worktreeId: soloWorktreeId,
      runtimeEnvironmentId: null,
      language: 'typescript',
      mode: 'edit'
    },
    { executionHostId: 'ssh:box' }
  )
  expect(soloReopenId).toBe(soloPath)
  expect(
    findReusableEditorFile(
      useAppStore.getState(),
      {
        filePath: soloPath,
        worktreeId: soloWorktreeId,
        runtimeEnvironmentId: null
      },
      null,
      ['edit'],
      { executionHostId: 'local' }
    )
  ).toBeUndefined()
})

it('allocates distinct editor file IDs for two external SSH targets sharing a worktree and path', () => {
  const store = createEditorTabsStore()
  const idA = openEdit(store, '/tmp/notes.txt', {
    relativePath: '/tmp/notes.txt',
    runtimeEnvironmentId: null,
    externalSshTargetId: 'ssh-a'
  })
  const idB = openEdit(store, '/tmp/notes.txt', {
    relativePath: '/tmp/notes.txt',
    runtimeEnvironmentId: null,
    externalSshTargetId: 'ssh-b'
  })

  expect(idA).toBe('/tmp/notes.txt')
  expect(idB).toBe(buildOwnedEditorFileId('/tmp/notes.txt', 'wt-1', null, 'ssh:ssh-b'))
  expect(idB).not.toBe(idA)

  const openFiles = store.getState().openFiles
  expect(openFiles).toHaveLength(2)
  const recordA = openFiles.find((file) => file.id === idA)
  const recordB = openFiles.find((file) => file.id === idB)
  expect(recordA?.externalSshTargetId).toBe('ssh-a')
  expect(recordA?.executionHostId).toBeUndefined()
  expect(recordB?.externalSshTargetId).toBe('ssh-b')
  expect(recordB?.executionHostId).toBeUndefined()

  // Repeat opens still reuse their own target's record.
  expect(
    openEdit(store, '/tmp/notes.txt', {
      relativePath: '/tmp/notes.txt',
      runtimeEnvironmentId: null,
      externalSshTargetId: 'ssh-a'
    })
  ).toBe(idA)
  expect(
    openEdit(store, '/tmp/notes.txt', {
      relativePath: '/tmp/notes.txt',
      runtimeEnvironmentId: null,
      externalSshTargetId: 'ssh-b'
    })
  ).toBe(idB)
})
