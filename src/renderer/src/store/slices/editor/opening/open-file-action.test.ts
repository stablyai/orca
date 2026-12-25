import { afterEach, expect, it, vi } from 'vitest'
import { createEditorTabsStore } from '../editor-slice-test-harness'
import { beginPendingTab } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { captureEditorOpenLinkIntent } from '../tabs/editor-open-target-group'
import { findReusableEditorFile, mayShareEditorBackingFile } from '../file-ids/editor-file-ids'
import { decisionTab } from '@/components/editor/external-changes/reload-from-disk/editor-reload-tab-state'
import { resolveTerminalFileLink } from '../../../../../../shared/terminal/links/terminal-links'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { makeWorktree } from '../../worktrees/worktree.test-fixture'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'
import type { OpenFile } from '../types/open-file'
import type { OpenFileOptions } from '../types/editor-files-slice'

afterEach(() => vi.unstubAllGlobals())

type TabsStore = ReturnType<typeof createEditorTabsStore>
type EditOverrides = Partial<Omit<OpenFile, 'id' | 'isDirty' | 'filePath' | 'mode'>>

function makeRepo(overrides: Partial<Repo> & { id: string; path: string }): Repo {
  return { displayName: overrides.id, badgeColor: '#000000', addedAt: 0, ...overrides }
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

it('drops a heading anchor armed by an earlier link open so a later open does not jump', () => {
  const store = createEditorTabsStore()
  store.setState({ pendingMarkdownAnchor: { fileId: '/repo/docs/guide.md', anchor: 'install' } })

  openEdit(store, '/repo/docs/guide.md', { relativePath: 'docs/guide.md', language: 'markdown' })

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
  const explorerId = openEdit(store, 'C:\\proj\\src\\app.ts', {
    relativePath: 'src/app.ts',
    worktreeId: folderId
  })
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
      { filePath: 'C:/proj/src/app.ts', worktreeId: folderId, runtimeEnvironmentId: null },
      null,
      ['edit']
    )?.id
  ).toBe(explorerId)
})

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

it('prefers an exact path match over an earlier Windows spelling alias in restored sessions', () => {
  vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' })
  const store = createEditorTabsStore()
  const base = {
    relativePath: 'src/app.ts',
    worktreeId: 'wt-1',
    language: 'typescript',
    isDirty: false,
    mode: 'edit' as const
  }
  store.setState({
    openFiles: [
      { ...base, id: 'C:\\proj\\src\\app.ts', filePath: 'C:\\proj\\src\\app.ts' },
      { ...base, id: 'C:/proj/src/app.ts', filePath: 'C:/proj/src/app.ts' }
    ]
  })

  expect(openEdit(store, 'C:/proj/src/app.ts', { relativePath: 'src/app.ts' })).toBe(
    'C:/proj/src/app.ts'
  )
})

it('deduplicates remote Windows spellings from macOS and Linux paired or SSH hosts', () => {
  vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' })
  const pairedWinStore = createEditorTabsStore()
  const env = { relativePath: 'src/app.ts', runtimeEnvironmentId: 'env-win' }
  const pairedDriveId = openEdit(pairedWinStore, 'C:\\proj\\src\\app.ts', env)
  expect(openEdit(pairedWinStore, 'c:/proj/src/app.ts', env)).toBe(pairedDriveId)

  const pairedUncId = openEdit(pairedWinStore, '\\\\SERVER\\share\\src\\app.ts', env)
  expect(openEdit(pairedWinStore, '//SERVER/share/src/app.ts', env)).toBe(pairedUncId)

  const sshWinStore = createEditorTabsStore()
  sshWinStore.setState({
    repos: [makeRepo({ id: 'repo-1', path: 'C:\\proj', connectionId: 'ssh-win' })],
    worktreesByRepo: {
      'repo-1': [makeWorktree({ id: 'wt-1', repoId: 'repo-1', path: 'C:\\proj' })]
    }
  })
  const sshWinId = openEdit(sshWinStore, 'C:\\proj\\src\\app.ts', { relativePath: 'src/app.ts' })
  expect(openEdit(sshWinStore, 'C:/proj/src/app.ts', { relativePath: 'src/app.ts' })).toBe(sshWinId)
})

it('keeps remote POSIX paths, cross-host tabs, grants, and cross-worktree previews isolated', () => {
  vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' })

  // Remote Linux SSH repo viewed from Windows: // paths with literal backslashes stay distinct.
  const sshLinuxStore = createEditorTabsStore()
  sshLinuxStore.setState({
    repos: [makeRepo({ id: 'repo-1', path: '/srv/repo', connectionId: 'ssh-linux' })],
    worktreesByRepo: {
      'repo-1': [makeWorktree({ id: 'wt-1', repoId: 'repo-1', path: '/srv/repo' })]
    }
  })
  openEdit(sshLinuxStore, '//srv/a\\b.ts', { relativePath: 'a\\b.ts' })
  openEdit(sshLinuxStore, '//srv/a/b.ts', { relativePath: 'a/b.ts' })
  openEdit(sshLinuxStore, '\\\\srv\\a\\b.ts', { relativePath: 'a\\b.ts' })
  expect(sshLinuxStore.getState().openFiles.map((file) => file.filePath)).toEqual([
    '//srv/a\\b.ts',
    '//srv/a/b.ts'
  ])

  // Distinct external SSH target, executionHostId, and terminal artifact grants must not collapse.
  const isolationStore = createEditorTabsStore()
  const localId = openEdit(isolationStore, 'C:\\proj\\src\\app.ts', {
    relativePath: 'src/app.ts',
    runtimeEnvironmentId: null
  })
  expect(
    openEdit(isolationStore, 'C:/proj/src/app.ts', {
      relativePath: 'src/app.ts',
      runtimeEnvironmentId: null,
      externalSshTargetId: 'ssh-win-2'
    })
  ).not.toBe(localId)
  expect(
    openEdit(
      isolationStore,
      'c:/proj/src/app.ts',
      { relativePath: 'src/app.ts', runtimeEnvironmentId: null, readOnly: true },
      { executionHostId: 'ssh:win-other' }
    )
  ).not.toBe(localId)

  const grantedId = openEdit(isolationStore, 'C:/other/granted.ts', {
    runtimeEnvironmentId: null,
    terminalArtifactGrantId: 'grant-1'
  })
  expect(
    openEdit(isolationStore, 'C:\\other\\granted.ts', { runtimeEnvironmentId: null })
  ).not.toBe(grantedId)

  const readmeId = openEdit(isolationStore, 'C:\\proj\\src\\readme.md', {
    relativePath: 'src/readme.md',
    runtimeEnvironmentId: null,
    language: 'markdown'
  })
  const query = {
    filePath: 'C:/proj/src/readme.md',
    worktreeId: 'wt-1',
    runtimeEnvironmentId: null
  }
  expect(findReusableEditorFile(isolationStore.getState(), query, null, ['edit'])?.id).toBe(
    readmeId
  )
  expect(
    findReusableEditorFile(
      isolationStore.getState(),
      { ...query, externalSshTargetId: 'ssh-win-3' },
      null,
      ['edit']
    )
  ).toBeUndefined()
  expect(
    findReusableEditorFile(
      isolationStore.getState(),
      { ...query, terminalArtifactGrantId: 'grant-new' },
      null,
      ['edit']
    )
  ).toBeUndefined()

  // Preview opened before an edit tab with the other spelling reuses the preview, reconnects its
  // source id to the live edit tab, preserves its path fields, and stays isolated across worktrees.
  const previewStore = createEditorTabsStore()
  previewStore.getState().openMarkdownPreview({
    filePath: 'C:/proj/docs/guide.md',
    relativePath: 'C:/proj/docs/guide.md',
    worktreeId: 'wt-1',
    language: 'markdown'
  })
  const editGuideId = openEdit(previewStore, 'C:\\proj\\docs\\guide.md', {
    relativePath: 'docs/guide.md',
    language: 'markdown'
  })
  previewStore.getState().openMarkdownPreview({
    filePath: 'C:\\proj\\docs\\guide.md',
    relativePath: 'docs/guide.md',
    worktreeId: 'wt-1',
    language: 'markdown'
  })
  const previews = previewStore
    .getState()
    .openFiles.filter((file) => file.mode === 'markdown-preview')
  expect(previews).toHaveLength(1)
  expect(previews[0]?.markdownPreviewSourceFileId).toBe(editGuideId)
  expect(previews[0]?.filePath).toBe('C:/proj/docs/guide.md')
  expect(previews[0]?.relativePath).toBe('C:/proj/docs/guide.md')
  expect(decisionTab(previewStore.getState(), previews[0]!).id).toBe(editGuideId)

  previewStore.getState().openMarkdownPreview(
    {
      filePath: 'C:\\proj\\docs\\guide.md',
      relativePath: 'docs/guide.md',
      worktreeId: 'wt-1',
      language: 'markdown'
    },
    { sourceFileId: editGuideId }
  )
  previewStore.getState().openMarkdownPreview({
    filePath: 'C:/proj/docs/guide.md',
    relativePath: 'docs/guide.md',
    worktreeId: 'wt-2',
    language: 'markdown'
  })
  expect(
    previewStore
      .getState()
      .openFiles.filter((file) => file.mode === 'markdown-preview' && file.worktreeId === 'wt-1')
  ).toHaveLength(1)
  expect(
    previewStore
      .getState()
      .openFiles.filter((file) => file.mode === 'markdown-preview' && file.worktreeId === 'wt-2')
  ).toHaveLength(1)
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

it('scopes pendingEditorFocusRequest clearing to the opened workspace', () => {
  const store = createEditorTabsStore()
  const fileAId = openEdit(store, '/repo-a/a.ts', { worktreeId: 'wt-a' }, { focusEditor: false })
  store.getState().createUnifiedTab('wt-a', 'editor', { entityId: fileAId, label: 'a.ts' })
  openEdit(store, '/repo-a/a.ts', { worktreeId: 'wt-a' }, { focusEditor: true })
  expect(store.getState().pendingEditorFocusRequest?.worktreeId).toBe('wt-a')
  expect(store.getState().pendingEditorFocusRequest?.fileId).toBe('/repo-a/a.ts')

  // Foreground non-focus open in workspace B must not clear workspace A's pending focus request.
  openEdit(store, '/repo-b/b.ts', { worktreeId: 'wt-b' }, { focusEditor: false, preview: true })
  expect(store.getState().pendingEditorFocusRequest?.worktreeId).toBe('wt-a')
  expect(store.getState().pendingEditorFocusRequest?.fileId).toBe('/repo-a/a.ts')

  // Foreground non-focus open in workspace A supersedes workspace A's pending focus request.
  openEdit(store, '/repo-a/c.ts', { worktreeId: 'wt-a' }, { focusEditor: false, preview: true })
  expect(store.getState().pendingEditorFocusRequest).toBeNull()
})

it('does not let a deferred focusEditor open arm after a newer non-focus open in the same workspace', () => {
  const store = createEditorTabsStore()
  const fileAId = openEdit(store, '/repo-a/a.ts', { worktreeId: 'wt-a' }, { focusEditor: false })
  const tabA = store.getState().createUnifiedTab('wt-a', 'editor', {
    entityId: fileAId,
    label: 'a.ts'
  })
  const fileCId = openEdit(store, '/repo-a/c.ts', { worktreeId: 'wt-a' }, { focusEditor: false })
  store.getState().createUnifiedTab('wt-a', 'editor', { entityId: fileCId, label: 'c.ts' })
  store.setState({ pendingEditorFocusRequest: null })

  // Simulate a layout-owner round trip deferring fileA's focus handoff.
  const settleTabA = beginPendingTab(tabA.id, 'wt-a', fileAId, { kind: 'open' })
  openEdit(store, '/repo-a/a.ts', { worktreeId: 'wt-a' }, { focusEditor: true })
  expect(store.getState().pendingEditorFocusRequest).toBeNull()

  // While fileA waits on main's frame, a newer Explorer non-focus preview runs in wt-a.
  openEdit(store, '/repo-a/b.ts', { worktreeId: 'wt-a' }, { focusEditor: false, preview: true })
  settleTabA(tabA.id)
  expect(store.getState().pendingEditorFocusRequest).toBeNull()

  // A later explicit focus open still arms pendingEditorFocusRequest normally.
  openEdit(store, '/repo-a/c.ts', { worktreeId: 'wt-a' }, { focusEditor: true })
  expect(store.getState().pendingEditorFocusRequest?.fileId).toBe('/repo-a/c.ts')
  expect(store.getState().pendingEditorFocusRequest?.worktreeId).toBe('wt-a')
})
