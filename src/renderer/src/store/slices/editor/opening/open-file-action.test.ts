import { afterEach, expect, it, vi } from 'vitest'
import { createEditorTabsStore } from '../editor-slice-test-harness'
import { captureEditorOpenLinkIntent } from '../tabs/editor-open-target-group'
import { findReusableEditorFile, mayShareEditorBackingFile } from '../file-ids/editor-file-ids'
import { resolveTerminalFileLink } from '../../../../../../shared/terminal/links/terminal-links'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { makeWorktree } from '../../worktrees/worktree.test-fixture'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'
import type { OpenFile } from '../types/open-file'

afterEach(() => vi.unstubAllGlobals())

function makeRepo(overrides: Partial<Repo> & { id: string; path: string }): Repo {
  return {
    displayName: overrides.id,
    badgeColor: '#000000',
    addedAt: 0,
    ...overrides
  }
}

function makeFolderWorkspace(
  overrides: Partial<FolderWorkspace> & { id: string; projectGroupId: string; folderPath: string }
): FolderWorkspace {
  return {
    name: overrides.id,
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    createdAt: 0,
    updatedAt: 0,
    ...overrides
  }
}

function makeProjectGroup(overrides: Partial<ProjectGroup> & { id: string }): ProjectGroup {
  return {
    name: overrides.id,
    parentPath: null,
    parentGroupId: null,
    createdFrom: 'manual',
    tabOrder: 0,
    isCollapsed: false,
    color: null,
    createdAt: 0,
    updatedAt: 0,
    ...overrides
  }
}

function expectSyncId(result: string | Promise<string | undefined>): string {
  expect(typeof result).toBe('string')
  if (typeof result !== 'string') {
    throw new Error('Expected synchronous openFile id')
  }
  return result
}

it('drops a heading anchor armed by an earlier link open so a later open does not jump', () => {
  const store = createEditorTabsStore()
  store.setState({ pendingMarkdownAnchor: { fileId: '/repo/docs/guide.md', anchor: 'install' } })

  store.getState().openFile({
    filePath: '/repo/docs/guide.md',
    relativePath: 'docs/guide.md',
    worktreeId: 'wt-1',
    language: 'markdown',
    mode: 'edit'
  })

  expect(store.getState().openFiles.map((file) => file.filePath)).toEqual(['/repo/docs/guide.md'])
  expect(store.getState().pendingMarkdownAnchor).toBeNull()
})

it('reuses a local Windows folder tab on terminal link open without creating a second tab or split', () => {
  vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' })
  const store = createEditorTabsStore()
  const folderId = folderWorkspaceKey('folder-1')
  store.setState({
    activeWorktreeId: folderId,
    projectGroups: [makeProjectGroup({ id: 'pg-1', name: 'proj', executionHostId: 'local' })],
    folderWorkspaces: [
      makeFolderWorkspace({
        id: 'folder-1',
        projectGroupId: 'pg-1',
        folderPath: 'C:\\proj',
        name: 'proj',
        executionHostId: 'local'
      })
    ]
  })

  const terminalTab = store.getState().createUnifiedTab(folderId, 'terminal', {
    entityId: 'term-1',
    label: 'Terminal'
  })
  const explorerId = expectSyncId(
    store.getState().openFile({
      filePath: 'C:\\proj\\src\\app.ts',
      relativePath: 'src/app.ts',
      worktreeId: folderId,
      language: 'typescript',
      mode: 'edit'
    })
  )
  // Layout-owner builds draw the tab when main's frame arrives; seed that drawn editor tab in the same group.
  const drawnTab = store.getState().createUnifiedTab(folderId, 'editor', {
    entityId: explorerId,
    label: 'src/app.ts'
  })
  const groupsBefore = store.getState().groupsByWorktree[folderId]?.length ?? 0

  // Resolve the printed backslash path through the real terminal link normalizer (produces C:/...).
  const resolvedLink = resolveTerminalFileLink(
    {
      displayText: 'C:\\proj\\src\\app.ts:3',
      pathText: 'C:\\proj\\src\\app.ts',
      line: 3,
      column: null,
      startIndex: 0,
      endIndex: 20
    },
    'C:\\proj'
  )
  expect(resolvedLink?.absolutePath).toBe('C:/proj/src/app.ts')

  const linkIntent = captureEditorOpenLinkIntent(store.getState(), folderId, terminalTab.id)
  const linked = store.getState().openFileForLink(
    {
      filePath: resolvedLink!.absolutePath,
      relativePath: 'src/app.ts',
      worktreeId: folderId,
      language: 'typescript',
      mode: 'edit'
    },
    { forceContentReload: true },
    linkIntent
  )

  expect(linked && 'fileId' in linked ? linked.fileId : null).toBe(explorerId)
  expect(linked && 'viewStateId' in linked ? linked.viewStateId : null).toBe(drawnTab.id)
  expect(store.getState().openFiles.map((file) => file.filePath)).toEqual(['C:\\proj\\src\\app.ts'])
  expect(store.getState().groupsByWorktree[folderId]?.length ?? 0).toBe(groupsBefore)
  expect(
    (store.getState().unifiedTabsByWorktree[folderId] ?? []).filter(
      (tab) => tab.contentType === 'editor'
    )
  ).toHaveLength(1)
  expect(
    findReusableEditorFile(
      store.getState(),
      {
        filePath: 'C:/proj/src/app.ts',
        worktreeId: folderId,
        runtimeEnvironmentId: null
      },
      null,
      ['edit']
    )?.id
  ).toBe(explorerId)
})

it('folds local Windows slashes, drive case, UNC server case, and WSL aliases while keeping distinct names apart', () => {
  vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' })
  const store = createEditorTabsStore()
  const open = (filePath: string, relativePath = filePath) =>
    expectSyncId(
      store.getState().openFile({
        filePath,
        relativePath,
        worktreeId: 'wt-1',
        language: 'typescript',
        mode: 'edit'
      })
    )

  const driveId = open('C:\\repo\\src\\app.ts', 'src/app.ts')
  expect(open('C:/repo/src/app.ts', 'src/app.ts')).toBe(driveId)
  expect(open('c:/repo/src/app.ts', 'src/app.ts')).toBe(driveId)

  // Outside-project alias preserves the existing tab's path spelling for relativePath too.
  const externalId = open('C:\\other\\notes.ts', 'C:\\other\\notes.ts')
  expect(open('C:/other/notes.ts', 'C:/other/notes.ts')).toBe(externalId)
  expect(store.getState().openFiles.find((f) => f.id === externalId)?.relativePath).toBe(
    'C:\\other\\notes.ts'
  )

  const uncId = open('\\\\SERVER\\share\\src\\app.ts', 'src/app.ts')
  expect(open('//server/share/src/app.ts', 'src/app.ts')).toBe(uncId)
  expect(open('//SERVER/share/src/app.ts', 'src/app.ts')).toBe(uncId)

  const wslId = open('\\\\wsl$\\Ubuntu\\home\\dev\\app.ts', 'app.ts')
  expect(open('\\\\wsl.localhost\\Ubuntu\\home\\dev\\app.ts', 'app.ts')).toBe(wslId)

  // Case-sensitive dirs, NTFS NFC/NFD, and POSIX literal backslashes stay distinct.
  open('C:/repo/src/App.ts', 'src/App.ts')
  open('C:/repo/src/caf\u00e9.ts', 'src/caf\u00e9.ts')
  open('C:/repo/src/cafe\u0301.ts', 'src/cafe\u0301.ts')
  open('/posix/a\\b.ts', 'a\\b.ts')
  open('/posix/a/b.ts', 'a/b.ts')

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

it('prefers an exact path match over an earlier Windows spelling alias in restored sessions', () => {
  vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' })
  const store = createEditorTabsStore()
  store.setState({
    openFiles: [
      {
        id: 'C:\\proj\\src\\app.ts',
        filePath: 'C:\\proj\\src\\app.ts',
        relativePath: 'src/app.ts',
        worktreeId: 'wt-1',
        language: 'typescript',
        isDirty: false,
        mode: 'edit'
      },
      {
        id: 'C:/proj/src/app.ts',
        filePath: 'C:/proj/src/app.ts',
        relativePath: 'src/app.ts',
        worktreeId: 'wt-1',
        language: 'typescript',
        isDirty: false,
        mode: 'edit'
      }
    ]
  })

  expect(
    expectSyncId(
      store.getState().openFile({
        filePath: 'C:/proj/src/app.ts',
        relativePath: 'src/app.ts',
        worktreeId: 'wt-1',
        language: 'typescript',
        mode: 'edit'
      })
    )
  ).toBe('C:/proj/src/app.ts')
})

it('deduplicates remote Windows spellings from macOS and Linux paired or SSH hosts', () => {
  vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' })
  const pairedWinStore = createEditorTabsStore()
  const pairedDriveId = expectSyncId(
    pairedWinStore.getState().openFile({
      filePath: 'C:\\proj\\src\\app.ts',
      relativePath: 'src/app.ts',
      worktreeId: 'wt-1',
      runtimeEnvironmentId: 'env-win',
      language: 'typescript',
      mode: 'edit'
    })
  )
  expect(
    expectSyncId(
      pairedWinStore.getState().openFile({
        filePath: 'c:/proj/src/app.ts',
        relativePath: 'src/app.ts',
        worktreeId: 'wt-1',
        runtimeEnvironmentId: 'env-win',
        language: 'typescript',
        mode: 'edit'
      })
    )
  ).toBe(pairedDriveId)

  const pairedUncId = expectSyncId(
    pairedWinStore.getState().openFile({
      filePath: '\\\\SERVER\\share\\src\\app.ts',
      relativePath: 'src/app.ts',
      worktreeId: 'wt-1',
      runtimeEnvironmentId: 'env-win',
      language: 'typescript',
      mode: 'edit'
    })
  )
  expect(
    expectSyncId(
      pairedWinStore.getState().openFile({
        filePath: '//SERVER/share/src/app.ts',
        relativePath: 'src/app.ts',
        worktreeId: 'wt-1',
        runtimeEnvironmentId: 'env-win',
        language: 'typescript',
        mode: 'edit'
      })
    )
  ).toBe(pairedUncId)

  const sshWinStore = createEditorTabsStore()
  sshWinStore.setState({
    repos: [makeRepo({ id: 'repo-1', path: 'C:\\proj', connectionId: 'ssh-win' })],
    worktreesByRepo: {
      'repo-1': [makeWorktree({ id: 'wt-1', repoId: 'repo-1', path: 'C:\\proj' })]
    }
  })
  const sshWinId = expectSyncId(
    sshWinStore.getState().openFile({
      filePath: 'C:\\proj\\src\\app.ts',
      relativePath: 'src/app.ts',
      worktreeId: 'wt-1',
      language: 'typescript',
      mode: 'edit'
    })
  )
  expect(
    expectSyncId(
      sshWinStore.getState().openFile({
        filePath: 'C:/proj/src/app.ts',
        relativePath: 'src/app.ts',
        worktreeId: 'wt-1',
        language: 'typescript',
        mode: 'edit'
      })
    )
  ).toBe(sshWinId)
})

it('keeps remote POSIX paths, cross-host tabs, and terminal artifact grants isolated', () => {
  vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' })

  // Remote Linux SSH repo viewed from Windows: // paths with literal backslashes stay distinct.
  const sshLinuxStore = createEditorTabsStore()
  sshLinuxStore.setState({
    repos: [makeRepo({ id: 'repo-1', path: '/srv/repo', connectionId: 'ssh-linux' })],
    worktreesByRepo: {
      'repo-1': [makeWorktree({ id: 'wt-1', repoId: 'repo-1', path: '/srv/repo' })]
    }
  })
  sshLinuxStore.getState().openFile({
    filePath: '//srv/a\\b.ts',
    relativePath: 'a\\b.ts',
    worktreeId: 'wt-1',
    language: 'typescript',
    mode: 'edit'
  })
  sshLinuxStore.getState().openFile({
    filePath: '//srv/a/b.ts',
    relativePath: 'a/b.ts',
    worktreeId: 'wt-1',
    language: 'typescript',
    mode: 'edit'
  })
  // A remote \\ request must not rewrite literal backslashes inside an existing POSIX // path.
  sshLinuxStore.getState().openFile({
    filePath: '\\\\srv\\a\\b.ts',
    relativePath: 'a\\b.ts',
    worktreeId: 'wt-1',
    language: 'typescript',
    mode: 'edit'
  })
  expect(sshLinuxStore.getState().openFiles.map((file) => file.filePath)).toEqual([
    '//srv/a\\b.ts',
    '//srv/a/b.ts'
  ])

  // Distinct external SSH target, distinct executionHostId, and terminal artifact grants must not collapse.
  const isolationStore = createEditorTabsStore()
  const localId = expectSyncId(
    isolationStore.getState().openFile({
      filePath: 'C:\\proj\\src\\app.ts',
      relativePath: 'src/app.ts',
      worktreeId: 'wt-1',
      runtimeEnvironmentId: null,
      language: 'typescript',
      mode: 'edit'
    })
  )
  const externalSshId = expectSyncId(
    isolationStore.getState().openFile({
      filePath: 'C:/proj/src/app.ts',
      relativePath: 'src/app.ts',
      worktreeId: 'wt-1',
      runtimeEnvironmentId: null,
      externalSshTargetId: 'ssh-win-2',
      language: 'typescript',
      mode: 'edit'
    })
  )
  expect(externalSshId).not.toBe(localId)

  const differentExecutionHostId = expectSyncId(
    isolationStore.getState().openFile(
      {
        filePath: 'c:/proj/src/app.ts',
        relativePath: 'src/app.ts',
        worktreeId: 'wt-1',
        runtimeEnvironmentId: null,
        readOnly: true,
        language: 'typescript',
        mode: 'edit'
      },
      { executionHostId: 'ssh:win-other' }
    )
  )
  expect(differentExecutionHostId).not.toBe(localId)

  const grantedId = expectSyncId(
    isolationStore.getState().openFile({
      filePath: 'C:/other/granted.ts',
      relativePath: 'C:/other/granted.ts',
      worktreeId: 'wt-1',
      runtimeEnvironmentId: null,
      terminalArtifactGrantId: 'grant-1',
      language: 'typescript',
      mode: 'edit'
    })
  )
  const ungrantedOtherSpellingId = expectSyncId(
    isolationStore.getState().openFile({
      filePath: 'C:\\other\\granted.ts',
      relativePath: 'C:\\other\\granted.ts',
      worktreeId: 'wt-1',
      runtimeEnvironmentId: null,
      language: 'typescript',
      mode: 'edit'
    })
  )
  expect(ungrantedOtherSpellingId).not.toBe(grantedId)

  // Markdown preview source lookup reuses matching Windows aliases but keeps external SSH targets and grants isolated.
  const readmeId = expectSyncId(
    isolationStore.getState().openFile({
      filePath: 'C:\\proj\\src\\readme.md',
      relativePath: 'src/readme.md',
      worktreeId: 'wt-1',
      runtimeEnvironmentId: null,
      language: 'markdown',
      mode: 'edit'
    })
  )
  expect(
    findReusableEditorFile(
      isolationStore.getState(),
      {
        filePath: 'C:/proj/src/readme.md',
        worktreeId: 'wt-1',
        runtimeEnvironmentId: null
      },
      null,
      ['edit']
    )?.id
  ).toBe(readmeId)
  expect(
    findReusableEditorFile(
      isolationStore.getState(),
      {
        filePath: 'C:/proj/src/readme.md',
        worktreeId: 'wt-1',
        runtimeEnvironmentId: null,
        externalSshTargetId: 'ssh-win-3'
      },
      null,
      ['edit']
    )
  ).toBeUndefined()
  expect(
    findReusableEditorFile(
      isolationStore.getState(),
      {
        filePath: 'C:/proj/src/readme.md',
        worktreeId: 'wt-1',
        runtimeEnvironmentId: null,
        terminalArtifactGrantId: 'grant-new'
      },
      null,
      ['edit']
    )
  ).toBeUndefined()

  // Preview opened before an edit tab with the other spelling still reuses the existing preview tab.
  const previewStore = createEditorTabsStore()
  previewStore.getState().openMarkdownPreview({
    filePath: 'C:/proj/docs/guide.md',
    relativePath: 'docs/guide.md',
    worktreeId: 'wt-1',
    language: 'markdown'
  })
  previewStore.getState().openFile({
    filePath: 'C:\\proj\\docs\\guide.md',
    relativePath: 'docs/guide.md',
    worktreeId: 'wt-1',
    language: 'markdown',
    mode: 'edit'
  })
  previewStore.getState().openMarkdownPreview({
    filePath: 'C:/proj/docs/guide.md',
    relativePath: 'docs/guide.md',
    worktreeId: 'wt-1',
    language: 'markdown'
  })
  expect(
    previewStore.getState().openFiles.filter((file) => file.mode === 'markdown-preview')
  ).toHaveLength(1)
})

it('treats equivalent Windows path spellings as shared backing files without collapsing POSIX or cross-host paths', () => {
  vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' })
  const makeOpenFile = (overrides: Partial<OpenFile> & { filePath: string }): OpenFile => ({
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
      makeOpenFile({ filePath: 'C:\\tmp\\untitled.md' }),
      makeOpenFile({ filePath: 'c:/tmp/untitled.md', worktreeId: 'wt-2' })
    )
  ).toBe(true)
  expect(
    mayShareEditorBackingFile(
      makeOpenFile({ filePath: '//SERVER/share/untitled.md' }),
      makeOpenFile({ filePath: '//server/share/untitled.md', worktreeId: 'wt-2' })
    )
  ).toBe(true)
  expect(
    mayShareEditorBackingFile(
      makeOpenFile({ filePath: '/posix/a\\b.md' }),
      makeOpenFile({ filePath: '/posix/a/b.md', worktreeId: 'wt-2' })
    )
  ).toBe(false)
  expect(
    mayShareEditorBackingFile(
      makeOpenFile({ filePath: 'C:\\tmp\\untitled.md' }),
      makeOpenFile({ filePath: 'C:/tmp/untitled.md', externalSshTargetId: 'ssh-win' })
    )
  ).toBe(true)
  expect(
    mayShareEditorBackingFile(
      makeOpenFile({ filePath: 'C:\\tmp\\untitled.md', externalSshTargetId: 'ssh-a' }),
      makeOpenFile({ filePath: 'C:/tmp/untitled.md', externalSshTargetId: 'ssh-b' })
    )
  ).toBe(false)
})
