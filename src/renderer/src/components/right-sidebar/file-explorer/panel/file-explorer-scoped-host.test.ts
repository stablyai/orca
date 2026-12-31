// @vitest-environment happy-dom
import { createElement, type ReactNode } from 'react'
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { defaultFileSearchState } from '@/store/slices/editor/search/file-search-state'
import {
  captureFileExplorerOperationGuard,
  getFileExplorerOperationOwner
} from '@/lib/files/explorer/file-explorer-operation-owner'
import {
  fileExplorerTreeOwner,
  fileExplorerWorktreeSnapshotKey,
  keepFileExplorerTree,
  switchFileExplorerTree
} from '@/lib/files/explorer/file-explorer-worktree-snapshots'
import {
  clearFileExplorerUndoHistory,
  redoFileExplorer,
  undoFileExplorer
} from '@/lib/files/explorer/fileExplorerUndoRedo'
import { getWorkspaceFileRevealOwner } from '@/lib/files/os-open/reveal-in-file-manager'
import { isRevealOrEditorOpenBlocked } from '@/lib/files/os-open/local-path-open-guard'
import { selectWorkspaceRuntimeEnvironmentId } from '@/lib/workspace/ownership/workspace-runtime-environment'
import { renameFileOnDisk } from '@/lib/editor/file-operations/rename-file'
import { openFileInBrowserTab } from '@/lib/browser/documents/file-preview'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '#shared/project/groups/project-group-types'
import type { DirCache, TreeNode } from '@/lib/files/explorer/file-explorer-types'
import { activateFileExplorerNode } from '../mutations/useFileExplorerHandlers'
import { useFileDuplicate } from '../mutations/useFileDuplicate'
import { useFileExplorerMoveDrop } from '../mutations/useFileExplorerMoveDrop'
import { useFileExplorerInlineInput } from '../mutations/useFileExplorerInlineInput'
import { FileExplorerWorkspaceContext } from './file-explorer-workspace-context'
import { resolveFileSearchTargetFromState } from '../content-search/useFileSearchScope'
import { openMatchResult } from '../content-search/search-match-open'
import { createFileExplorerDirLoadTracker } from '../tree/file-explorer-dir-load-tracker'
import { loadMoreFileExplorerDir } from '../tree/file-explorer-dir-pages'
import * as listing from '../tree/file-explorer-directory-listing'
import { createFileSearchResultOwner } from '@/lib/files/search/file-search-result-owner'

const GROUP_HOME_KEY = 'folder:group-home'
const TWIN_FOLDER_ID = 'twin-folder'
const TWIN_FOLDER_KEY = `folder:${TWIN_FOLDER_ID}`

function makeProjectGroup(overrides: Partial<ProjectGroup> & { id: string }): ProjectGroup {
  return {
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
  }
}

function makeFolder(
  overrides: Partial<FolderWorkspace> & { id: string; folderPath: string; projectGroupId: string }
): FolderWorkspace {
  return {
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
  }
}

function seedTwinFoldersWithActiveGroupHome(): void {
  const localPg = makeProjectGroup({ id: 'pg-local', executionHostId: 'local' })
  const remoteAPg = makeProjectGroup({ id: 'pg-a', executionHostId: 'runtime:env-a' })
  const remoteBPg = makeProjectGroup({ id: 'pg-b', executionHostId: 'runtime:env-b' })
  const groupHome = makeFolder({
    id: 'group-home',
    projectGroupId: 'pg-local',
    folderPath: '/Users/yao/.orca/bots/group-home',
    executionHostId: 'local'
  })
  const remoteATwin = makeFolder({
    id: TWIN_FOLDER_ID,
    projectGroupId: 'pg-a',
    folderPath: '/shared/project',
    executionHostId: 'runtime:env-a'
  })
  const localTwin = makeFolder({
    id: TWIN_FOLDER_ID,
    projectGroupId: 'pg-local',
    folderPath: '/shared/project',
    executionHostId: 'local'
  })
  const remoteBTwin = makeFolder({
    id: TWIN_FOLDER_ID,
    projectGroupId: 'pg-b',
    folderPath: '/shared/project',
    executionHostId: 'runtime:env-b'
  })

  useAppStore.setState({
    activeWorktreeId: GROUP_HOME_KEY,
    activeWorkspaceExecutionHostId: 'local',
    projectGroups: [remoteAPg, localPg, remoteBPg],
    // List remoteA first so ID-only lookups would wrongly pick env-a.
    folderWorkspaces: [remoteATwin, groupHome, localTwin, remoteBTwin]
  })
}

afterEach(() => {
  clearFileExplorerUndoHistory()
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('scoped host handling for bot group file explorer', () => {
  it('clears search state for the linked workspace instead of the group home when opening Files', () => {
    seedTwinFoldersWithActiveGroupHome()
    useAppStore.setState({
      rightSidebarOpen: false,
      fileSearchStateByWorktree: {
        [TWIN_FOLDER_KEY]: {
          ...defaultFileSearchState(),
          active: true,
          query: 'needle',
          loading: true
        },
        [GROUP_HOME_KEY]: {
          ...defaultFileSearchState(),
          active: true,
          query: 'group-note'
        }
      }
    })

    useAppStore.getState().showRightSidebarFiles({ worktreeId: TWIN_FOLDER_KEY })

    const next = useAppStore.getState()
    expect(next.rightSidebarOpen).toBe(true)
    expect(next.rightSidebarTab).toBe('explorer')
    expect(next.activeWorktreeId).toBe(GROUP_HOME_KEY)
    expect(next.fileSearchStateByWorktree[TWIN_FOLDER_KEY]?.active).toBe(false)
    expect(next.fileSearchStateByWorktree[TWIN_FOLDER_KEY]?.query).toBe('')
    expect(next.fileSearchStateByWorktree[TWIN_FOLDER_KEY]?.loading).toBe(false)
    expect(next.fileSearchStateByWorktree[GROUP_HOME_KEY]?.query).toBe('group-note')
  })

  it('resolves operation guards for twin folders when explicit scoped hostId is supplied', () => {
    seedTwinFoldersWithActiveGroupHome()
    const localOwner = getFileExplorerOperationOwner(TWIN_FOLDER_KEY, 'local')
    const remoteOwner = getFileExplorerOperationOwner(TWIN_FOLDER_KEY, 'runtime:env-a')

    expect(localOwner).toEqual({ kind: 'local' })
    expect(remoteOwner).toEqual({
      kind: 'runtime',
      environmentId: 'env-a',
      executionHostId: 'runtime:env-a'
    })

    expect(() => captureFileExplorerOperationGuard(TWIN_FOLDER_KEY, localOwner)).toThrow()
    const localGuard = captureFileExplorerOperationGuard(TWIN_FOLDER_KEY, localOwner, 'local')
    const remoteGuard = captureFileExplorerOperationGuard(
      TWIN_FOLDER_KEY,
      remoteOwner,
      'runtime:env-a'
    )

    expect(localGuard.assertCurrent().target).toEqual({ kind: 'local' })
    expect(remoteGuard.assertCurrent().target).toEqual({
      kind: 'environment',
      environmentId: 'env-a'
    })
  })

  it('forwards scoped executionHostId and placementWorkspaceId into editor opens', async () => {
    seedTwinFoldersWithActiveGroupHome()
    const openFile = vi.fn(() => 'file-1')
    const node: TreeNode = {
      name: 'index.ts',
      path: '/shared/project/index.ts',
      relativePath: 'index.ts',
      isDirectory: false,
      depth: 0,
      operationOwner: { kind: 'local' }
    }

    await activateFileExplorerNode({
      node,
      activeWorktreeId: TWIN_FOLDER_KEY,
      openFile,
      toggleDir: () => {},
      loadDir: async () => true,
      statPath: async () => ({ isDirectory: false }),
      markPathAsDirectory: () => {},
      setSelectedPath: () => {},
      placementWorkspaceId: GROUP_HOME_KEY,
      hostId: 'local'
    })

    expect(openFile).toHaveBeenCalledWith(
      expect.objectContaining({
        filePath: '/shared/project/index.ts',
        worktreeId: TWIN_FOLDER_KEY
      }),
      expect.objectContaining({
        placementWorkspaceId: GROUP_HOME_KEY,
        executionHostId: 'local'
      })
    )

    const matchOpenFile = vi.fn(() => 'file-2')
    openMatchResult({
      resultOwner: createFileSearchResultOwner(TWIN_FOLDER_KEY, null, {
        rootPath: '/shared/project',
        executionHostId: 'local'
      }),
      fileResult: {
        filePath: '/shared/project/index.ts',
        relativePath: 'index.ts',
        matches: [{ line: 1, column: 1, matchLength: 4, lineContent: 'test' }]
      },
      match: { line: 1, column: 1, matchLength: 4, lineContent: 'test' },
      openFile: matchOpenFile,
      placementWorkspaceId: GROUP_HOME_KEY,
      hostId: 'local',
      setMarkdownViewMode: () => {},
      setPendingEditorReveal: () => {},
      revealRafRef: { current: null },
      revealInnerRafRef: { current: null }
    })

    expect(matchOpenFile).toHaveBeenCalledWith(
      expect.objectContaining({ worktreeId: TWIN_FOLDER_KEY }),
      expect.objectContaining({
        placementWorkspaceId: GROUP_HOME_KEY,
        executionHostId: 'local'
      })
    )
  })

  it('passes scoped host through renameFileOnDisk and preserves it across undo and redo', async () => {
    seedTwinFoldersWithActiveGroupHome()
    const renames: { oldPath: string; newPath: string }[] = []
    vi.stubGlobal('api', {
      fs: {
        rename: vi.fn(async (args: { oldPath: string; newPath: string }) => {
          renames.push({ oldPath: args.oldPath, newPath: args.newPath })
        })
      }
    })

    await renameFileOnDisk({
      oldPath: '/shared/project/old.ts',
      newName: 'renamed.ts',
      worktreeId: TWIN_FOLDER_KEY,
      worktreePath: '/shared/project',
      operationOwner: { kind: 'local' },
      hostId: 'local'
    })

    expect(renames).toEqual([
      { oldPath: '/shared/project/old.ts', newPath: '/shared/project/renamed.ts' }
    ])

    await undoFileExplorer()
    expect(renames).toEqual([
      { oldPath: '/shared/project/old.ts', newPath: '/shared/project/renamed.ts' },
      { oldPath: '/shared/project/renamed.ts', newPath: '/shared/project/old.ts' }
    ])

    await redoFileExplorer()
    expect(renames).toEqual([
      { oldPath: '/shared/project/old.ts', newPath: '/shared/project/renamed.ts' },
      { oldPath: '/shared/project/renamed.ts', newPath: '/shared/project/old.ts' },
      { oldPath: '/shared/project/old.ts', newPath: '/shared/project/renamed.ts' }
    ])
  })

  it('places browser previews in the group home while resolving the linked twin workspace copy', () => {
    seedTwinFoldersWithActiveGroupHome()
    const createBrowserTab = vi.fn((worktreeId: string, url: string) => ({
      id: 'browser-tab-1',
      worktreeId,
      url,
      title: 'preview.html',
      loading: false,
      faviconUrl: null,
      canGoBack: false,
      canGoForward: false,
      loadError: null,
      createdAt: 1
    }))
    useAppStore.setState({ createBrowserTab })

    const plan = openFileInBrowserTab({
      filePath: '/shared/project/preview.html',
      worktreeId: TWIN_FOLDER_KEY,
      placementWorkspaceId: GROUP_HOME_KEY,
      fileExecutionHostId: 'local'
    })

    expect(plan.status).toBe('browser-tab')
    expect(createBrowserTab).toHaveBeenCalledWith(
      GROUP_HOME_KEY,
      expect.stringContaining('preview.html'),
      expect.objectContaining({ title: 'preview.html', activate: true })
    )
  })

  it('resolves reveal/open-in owner using scoped hostId on twin folders', () => {
    seedTwinFoldersWithActiveGroupHome()
    const state = useAppStore.getState()

    const unscoped = getWorkspaceFileRevealOwner(state, TWIN_FOLDER_KEY, {
      runtimeEnvironmentId: null
    })
    const localScoped = getWorkspaceFileRevealOwner(state, TWIN_FOLDER_KEY, {
      runtimeEnvironmentId: null,
      hostId: 'local'
    })
    const remoteScoped = getWorkspaceFileRevealOwner(state, TWIN_FOLDER_KEY, {
      runtimeEnvironmentId: 'env-a',
      hostId: 'runtime:env-a'
    })

    expect(unscoped).toBe('unresolved')
    expect(localScoped).toBe('local')
    expect(isRevealOrEditorOpenBlocked(localScoped)).toBe(false)
    expect(remoteScoped).toBe('runtime:env-a')
    expect(isRevealOrEditorOpenBlocked(remoteScoped)).toBe(true)
  })

  it('resolves content-search target ownership unambiguously with scoped hostId on twin folders', () => {
    seedTwinFoldersWithActiveGroupHome()
    const state = useAppStore.getState()

    const unscoped = resolveFileSearchTargetFromState(state, TWIN_FOLDER_KEY)
    const localTarget = resolveFileSearchTargetFromState(state, TWIN_FOLDER_KEY, 'local')
    const remoteTarget = resolveFileSearchTargetFromState(state, TWIN_FOLDER_KEY, 'runtime:env-a')

    expect(unscoped.ownerIsTwin).toBe(true)
    expect(localTarget).toMatchObject({
      activeWorktreeId: TWIN_FOLDER_KEY,
      scopedHostId: 'local',
      runtimeEnvironmentId: null,
      executionHostId: 'local',
      ownerIsTwin: false
    })
    expect(remoteTarget).toMatchObject({
      activeWorktreeId: TWIN_FOLDER_KEY,
      scopedHostId: 'runtime:env-a',
      runtimeEnvironmentId: 'env-a',
      executionHostId: 'runtime:env-a',
      ownerIsTwin: false
    })
  })

  it('resolves runtime environment id for read errors on the scoped host instead of the first twin row', () => {
    seedTwinFoldersWithActiveGroupHome()
    const state = useAppStore.getState()

    // env-a is listed first in folderWorkspaces, so ID-only lookup returns env-a.
    expect(selectWorkspaceRuntimeEnvironmentId(state, TWIN_FOLDER_KEY)).toBe('env-a')
    // Scoped lookups must resolve host B or local without attributing host A's offline state.
    expect(selectWorkspaceRuntimeEnvironmentId(state, TWIN_FOLDER_KEY, 'runtime:env-b')).toBe(
      'env-b'
    )
    expect(selectWorkspaceRuntimeEnvironmentId(state, TWIN_FOLDER_KEY, 'local')).toBeNull()
  })

  it('keeps tree snapshots isolated between same-path twin folders on distinct hosts', () => {
    seedTwinFoldersWithActiveGroupHome()
    const sharedPath = '/shared/project'

    const keyLocal = fileExplorerWorktreeSnapshotKey(TWIN_FOLDER_KEY, sharedPath, 'local')
    const keyRemote = fileExplorerWorktreeSnapshotKey(TWIN_FOLDER_KEY, sharedPath, 'runtime:env-a')
    expect(keyLocal).not.toBe(keyRemote)

    const ownerLocal = fileExplorerTreeOwner(TWIN_FOLDER_KEY, sharedPath, false, 'local')
    const ownerRemote = fileExplorerTreeOwner(TWIN_FOLDER_KEY, sharedPath, false, 'runtime:env-a')
    expect(ownerLocal?.key).not.toBe(ownerRemote?.key)

    const localCache: Record<string, DirCache> = {
      [sharedPath]: {
        children: [
          {
            name: 'local-only.txt',
            path: `${sharedPath}/local-only.txt`,
            relativePath: 'local-only.txt',
            isDirectory: false,
            depth: 0,
            operationOwner: { kind: 'local' }
          }
        ],
        operationOwner: { kind: 'local' }
      }
    }

    keepFileExplorerTree(ownerLocal, localCache)
    expect(switchFileExplorerTree(ownerLocal, localCache, ownerRemote)).toBeUndefined()
    const restoredLocal = switchFileExplorerTree(ownerRemote, {}, ownerLocal)
    expect(restoredLocal?.[sharedPath]?.children[0]?.name).toBe('local-only.txt')
  })

  it('forwards scoped hostId through paged directory loadMoreFileExplorerDir', async () => {
    seedTwinFoldersWithActiveGroupHome()
    const readSpy = vi.spyOn(listing, 'readFileExplorerDirectory').mockResolvedValue({
      entries: [{ name: 'b.ts', isDirectory: false, isSymlink: false }],
      operationOwner: {
        kind: 'runtime',
        environmentId: 'env-a',
        executionHostId: 'runtime:env-a'
      },
      paged: true
    })

    const dirPath = '/shared/project'
    let dirCache: Record<string, DirCache> = {
      [dirPath]: {
        children: [
          {
            name: 'a.ts',
            path: `${dirPath}/a.ts`,
            relativePath: 'a.ts',
            isDirectory: false,
            depth: 0,
            operationOwner: {
              kind: 'runtime',
              environmentId: 'env-a',
              executionHostId: 'runtime:env-a'
            }
          }
        ],
        operationOwner: {
          kind: 'runtime',
          environmentId: 'env-a',
          executionHostId: 'runtime:env-a'
        },
        more: { after: { name: 'a.ts', isDirectory: false } }
      }
    }

    await loadMoreFileExplorerDir({
      dirPath,
      activeWorktreeId: TWIN_FOLDER_KEY,
      worktreePath: dirPath,
      hostId: 'runtime:env-a',
      dirCache,
      loadingDirPaths: new Set(),
      dirLoadTracker: createFileExplorerDirLoadTracker(),
      setDirCache: (updater) => {
        dirCache = typeof updater === 'function' ? updater(dirCache) : updater
      },
      updateLoadingDirPaths: () => {}
    })

    expect(readSpy).toHaveBeenCalledWith(
      TWIN_FOLDER_KEY,
      dirPath,
      dirPath,
      expect.objectContaining({
        paged: true,
        after: { name: 'a.ts', isDirectory: false },
        hostId: 'runtime:env-a'
      })
    )
    expect(dirCache[dirPath]?.children.map((child) => child.name)).toEqual(['a.ts', 'b.ts'])
  })

  it('duplicates, drag-moves, and creates files unambiguously on twin folders with scoped host context', async () => {
    seedTwinFoldersWithActiveGroupHome()
    const copied: { sourcePath: string; destinationPath: string }[] = []
    const renamed: { oldPath: string; newPath: string }[] = []
    const created: string[] = []
    const openFile = vi.fn(() => 'created-file-1')
    useAppStore.setState({ openFile })
    vi.stubGlobal('api', {
      ui: {
        onAppMenuPaste: () => () => {},
        onWindowShortcutConsumed: () => () => {}
      },
      fs: {
        pathExists: async () => false,
        copy: async (args: { sourcePath: string; destinationPath: string }) => {
          copied.push({ sourcePath: args.sourcePath, destinationPath: args.destinationPath })
        },
        rename: async (args: { oldPath: string; newPath: string }) => {
          renamed.push({ oldPath: args.oldPath, newPath: args.newPath })
        },
        createFile: async (args: { filePath: string }) => {
          created.push(args.filePath)
        }
      }
    })

    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(
        FileExplorerWorkspaceContext.Provider,
        {
          value: {
            worktreeId: TWIN_FOLDER_KEY,
            placementWorkspaceId: GROUP_HOME_KEY,
            hostId: 'local'
          }
        },
        children
      )

    const { result: duplicateHook } = renderHook(() =>
      useFileDuplicate({
        activeWorktreeId: TWIN_FOLDER_KEY,
        worktreePath: '/shared/project',
        refreshDir: async () => {},
        hostId: 'local'
      })
    )
    act(() => {
      duplicateHook.current({
        name: 'app.ts',
        path: '/shared/project/app.ts',
        relativePath: 'app.ts',
        isDirectory: false,
        depth: 0,
        operationOwner: { kind: 'local' }
      })
    })
    await vi.waitFor(() => expect(copied).toHaveLength(1))
    expect(copied[0]).toEqual({
      sourcePath: '/shared/project/app.ts',
      destinationPath: '/shared/project/app copy.ts'
    })

    const { result: moveHook } = renderHook(
      () =>
        useFileExplorerMoveDrop({
          worktreePath: '/shared/project',
          activeWorktreeId: TWIN_FOLDER_KEY,
          refreshDir: async () => {},
          getOperationOwnerForPath: () => ({ kind: 'local' }),
          setDropTargetDir: () => {}
        }),
      { wrapper }
    )
    act(() => {
      moveHook.current('/shared/project/app.ts', '/shared/project/sub')
    })
    await vi.waitFor(() => expect(renamed).toHaveLength(1))
    expect(renamed[0]).toEqual({
      oldPath: '/shared/project/app.ts',
      newPath: '/shared/project/sub/app.ts'
    })

    const { result: inlineHook } = renderHook(
      () =>
        useFileExplorerInlineInput({
          activeWorktreeId: TWIN_FOLDER_KEY,
          worktreePath: '/shared/project',
          expanded: new Set(),
          scrollRef: { current: null },
          refreshDir: async () => {}
        }),
      { wrapper }
    )
    act(() => {
      inlineHook.current.startNew('file', '/shared/project', 0)
    })
    act(() => {
      inlineHook.current.handleInlineSubmit('fresh.ts')
    })
    await vi.waitFor(() => expect(openFile).toHaveBeenCalledTimes(1))
    expect(created).toEqual(['/shared/project/fresh.ts'])
    expect(openFile).toHaveBeenCalledWith(
      expect.objectContaining({
        filePath: '/shared/project/fresh.ts',
        worktreeId: TWIN_FOLDER_KEY
      }),
      expect.objectContaining({
        placementWorkspaceId: GROUP_HOME_KEY,
        executionHostId: 'local',
        newlyCreated: true
      })
    )
  })
})
