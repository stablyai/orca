// @vitest-environment happy-dom
import type { ComponentProps } from 'react'
import { cleanup, render, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import {
  buildFolderStatusMap,
  buildStatusMap,
  getPathDecoration
} from '../../../../../../shared/git/status/git-path-decoration'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import { buildTabStripLayoutKey } from '../../../tab-bar/model/tab-bar-item-label'
import {
  resolveEditorTabGitStatus,
  type TabBarItem
} from '../../../tab-bar/model/tab-bar-item-model'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import { buildWorktreeRenameState } from '@/store/slices/worktrees/session/worktree-identity-rename-state'
import { applyRemoveWorktreeSuccessState } from '@/store/slices/worktrees/teardown/remove-worktree-store-cleanup'
import { FileExplorerFilesTreePane } from './FileExplorerFilesTreePane'
import { createFileExplorerRowProjection } from './file-explorer-row-projection'
import type { TreeNode } from './file-explorer-types'

function entry(path: string, status: GitStatusEntry['status']): GitStatusEntry {
  return { path, status, area: status === 'untracked' ? 'untracked' : 'unstaged' }
}

afterEach(() => {
  cleanup()
})

describe('Explorer and editor tab Git badges under core.ignorecase', () => {
  it('matches file, folder, and tab badges across letter case only when ignoreCase is true', () => {
    const entries = [entry('src/components/Card.tsx', 'modified')]
    const exactStatusMap = buildStatusMap(entries, false)
    const ignoreCaseStatusMap = buildStatusMap(entries, true)
    const exactFolders = buildFolderStatusMap(entries, false)
    const ignoreCaseFolders = buildFolderStatusMap(entries, true)

    // Case-sensitive repos and older hosts stay exact so another file never gets a false M badge.
    expect(getPathDecoration(exactStatusMap, 'src/Components/Card.tsx')).toBeNull()
    expect(getPathDecoration(exactFolders, 'src/Components')).toBeNull()
    expect(
      resolveEditorTabGitStatus(
        {
          mode: 'edit',
          relativePath: 'src/Components/Card.tsx',
          filePath: '/repo/src/Components/Card.tsx'
        },
        exactStatusMap
      )
    ).toBeNull()

    // Case-insensitive repos match disk spelling for Explorer rows, folders, and editor tabs.
    expect(getPathDecoration(ignoreCaseStatusMap, 'src/Components/Card.tsx')).toBe('modified')
    expect(getPathDecoration(ignoreCaseStatusMap, 'src/Components/Button.tsx')).toBeNull()
    expect(getPathDecoration(ignoreCaseFolders, 'src/Components')).toBe('modified')
    expect(
      resolveEditorTabGitStatus(
        {
          mode: 'edit',
          relativePath: 'src\\Components\\Card.tsx',
          filePath: 'C:\\repo\\src\\Components\\Card.tsx'
        },
        ignoreCaseStatusMap
      )
    ).toBe('modified')
  })

  it('merges dominant folder status across case-variant spellings and handles NFD + case differences', () => {
    const entries = [
      entry('src/components/Card.tsx', 'modified'),
      entry('src/Components/New.tsx', 'untracked'),
      entry('src/Caf\u00e9/Note.md', 'modified')
    ]
    const statusMap = buildStatusMap(entries, true)
    const folderMap = buildFolderStatusMap(entries, true)

    // Both files live in one folder on disk, so modified (priority 4) must win over untracked (priority 3).
    expect(getPathDecoration(folderMap, 'src/Components')).toBe('modified')
    expect(getPathDecoration(folderMap, 'SRC/COMPONENTS')).toBe('modified')
    expect(getPathDecoration(statusMap, 'src/CAFE\u0301/Note.md')).toBe('modified')
    expect(getPathDecoration(folderMap, 'src/CAFE\u0301')).toBe('modified')
  })

  it('keeps exact matches first and refuses to guess on ambiguous conflicting case twins', () => {
    const entries = [
      entry('src/components/Card.tsx', 'modified'),
      entry('src/Components/Card.tsx', 'added')
    ]
    const statusMap = buildStatusMap(entries, true)

    expect(getPathDecoration(statusMap, 'src/Components/Card.tsx')).toBe('added')
    expect(getPathDecoration(statusMap, 'src/components/Card.tsx')).toBe('modified')
    expect(getPathDecoration(statusMap, 'src/COMPONENTS/Card.tsx')).toBeNull()
  })

  it('renders the Explorer M badge for mismatched-case rows only when gitStatusIgnoreCase is true', () => {
    const root = '/tmp/shop'
    const entries = [entry('src/components/Card.tsx', 'modified')]
    const rows: TreeNode[] = [
      {
        name: 'Components',
        path: `${root}/src/Components`,
        relativePath: 'src/Components',
        isDirectory: true,
        depth: 1
      },
      {
        name: 'Card.tsx',
        path: `${root}/src/Components/Card.tsx`,
        relativePath: 'src/Components/Card.tsx',
        isDirectory: false,
        depth: 2
      },
      {
        name: 'Button.tsx',
        path: `${root}/src/Components/Button.tsx`,
        relativePath: 'src/Components/Button.tsx',
        isDirectory: false,
        depth: 2
      }
    ]
    const renderTree = (ignoreCase: boolean) => {
      const none = new Set<string>()
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields FileExplorerFilesTreePane reads to paint badges.
      const props = {
        activeRepo: null,
        worktreePath: root,
        displayRootPath: root,
        explorerView: 'files',
        activeFileId: null,
        tree: {
          shownDirCache: { [root]: { children: rows } },
          loadingDirPaths: none,
          rootError: null,
          sourceWorkspaceId: null
        },
        selection: { selectedPaths: none },
        paneState: {
          scrollRef: { current: null },
          fileDropOwnerRef: { current: null },
          statusByRelativePath: buildStatusMap(entries, ignoreCase),
          folderStatusByRelativePath: buildFolderStatusMap(entries, ignoreCase),
          deletion: { deleteShortcutLabel: '' },
          dragDrop: { rootDragHandlers: {} },
          inlineInputState: { inlineInput: null },
          inlineInputIndex: -1,
          rowScrolling: {
            flashingPath: null,
            virtualizer: {
              getTotalSize: () => rows.length * 20,
              getVirtualItems: () =>
                rows.map((row, index) => ({ key: row.path, index, size: 20, start: index * 20 }))
            }
          },
          handlers: {},
          nodeCommands: {}
        },
        rowProjection: createFileExplorerRowProjection(rows),
        ignoredByRelativePath: none,
        rowExpandedPaths: new Set(rows.map((row) => row.path)),
        visibleRowCount: rows.length
      } as unknown as ComponentProps<typeof FileExplorerFilesTreePane>
      return render(
        <TooltipProvider>
          <FileExplorerFilesTreePane {...props} />
        </TooltipProvider>
      )
    }

    const rowButton = (view: ReturnType<typeof render>, label: string): HTMLElement => {
      const button = view.getByText(label).closest('button')
      if (!button) {
        throw new Error(`Expected button row for ${label}`)
      }
      return button
    }

    const exactView = renderTree(false)
    expect(within(rowButton(exactView, 'Components')).queryByText('M')).toBeNull()
    expect(within(rowButton(exactView, 'Card.tsx')).queryByText('M')).toBeNull()
    expect(within(rowButton(exactView, 'Button.tsx')).queryByText('M')).toBeNull()
    exactView.unmount()

    const ignoreCaseView = renderTree(true)
    expect(within(rowButton(ignoreCaseView, 'Components')).queryByText('M')).not.toBeNull()
    expect(within(rowButton(ignoreCaseView, 'Card.tsx')).queryByText('M')).not.toBeNull()
    expect(within(rowButton(ignoreCaseView, 'Button.tsx')).queryByText('M')).toBeNull()
  })

  it('changes the tab strip layout key when ignoreCase toggles a tab badge', () => {
    const entries = [entry('src/components/Card.tsx', 'modified')]
    const items: TabBarItem[] = [
      {
        type: 'editor',
        id: 'tab-card',
        unifiedTabId: 'tab-card',
        isPinned: false,
        data: {
          id: 'tab-card',
          filePath: '/repo/src/Components/Card.tsx',
          relativePath: 'src/Components/Card.tsx',
          worktreeId: 'wt-1',
          language: 'typescript',
          isDirty: false,
          mode: 'edit'
        }
      }
    ]
    const emptyChatNames = new Map()
    const exactKey = buildTabStripLayoutKey(
      items,
      false,
      {},
      buildStatusMap(entries, false),
      emptyChatNames
    )
    const ignoreCaseKey = buildTabStripLayoutKey(
      items,
      false,
      {},
      buildStatusMap(entries, true),
      emptyChatNames
    )
    expect(ignoreCaseKey).not.toBe(exactKey)
    expect(ignoreCaseKey).toContain(':modified:')
  })

  it('tracks, preserves on readError, renames, and clears gitStatusIgnoreCaseByWorktree in the store', () => {
    const store = createTestStore()
    const wt = 'repo::/tmp/shop'
    const renamed = 'repo::/tmp/shop-renamed'

    store.getState().setGitStatus(wt, {
      entries: [entry('src/components/Card.tsx', 'modified')],
      conflictOperation: 'unknown',
      ignoreCase: true
    })
    expect(store.getState().gitStatusIgnoreCaseByWorktree[wt]).toBe(true)

    // A failed read keeps the last known ignoreCase alongside the last known entries.
    store.getState().setGitStatus(wt, {
      entries: [],
      conflictOperation: 'unknown',
      readError: 'fatal: lock failed'
    })
    expect(store.getState().gitStatusIgnoreCaseByWorktree[wt]).toBe(true)

    // Worktree rename migrates the flag to the new worktree id.
    const renamedPatch = buildWorktreeRenameState(store.getState(), wt, renamed)
    store.setState(renamedPatch)
    expect(store.getState().gitStatusIgnoreCaseByWorktree[wt]).toBeUndefined()
    expect(store.getState().gitStatusIgnoreCaseByWorktree[renamed]).toBe(true)

    // Turning core.ignorecase off clears the flag even when status entries stay identical.
    store.getState().setGitStatus(renamed, {
      entries: [entry('src/components/Card.tsx', 'modified')],
      conflictOperation: 'unknown'
    })
    expect(store.getState().gitStatusIgnoreCaseByWorktree[renamed]).toBeUndefined()

    // Re-enabling and removing the worktree cleans up the entry.
    store.getState().setGitStatus(renamed, {
      entries: [],
      conflictOperation: 'unknown',
      ignoreCase: true
    })
    expect(store.getState().gitStatusIgnoreCaseByWorktree[renamed]).toBe(true)
    applyRemoveWorktreeSuccessState(store.setState, renamed, new Set())
    expect(store.getState().gitStatusIgnoreCaseByWorktree[renamed]).toBeUndefined()
  })
})
