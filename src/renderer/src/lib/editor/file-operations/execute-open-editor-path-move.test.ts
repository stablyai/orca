// @vitest-environment happy-dom
import { act } from '@testing-library/react'
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import {
  drawTabsFromMain,
  type TabsDrawnFromMain
} from '@/store/slices/tabs/tabs-drawn-from-main.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import {
  clearFileExplorerUndoHistory,
  undoFileExplorer
} from '@/components/right-sidebar/file-explorer/mutations/fileExplorerUndoRedo'
import { getFileExplorerOperationOwner } from '@/components/right-sidebar/file-explorer/navigation/file-explorer-operation-owner'
import { renameFileOnDisk } from './rename-file'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeRpcClientWithLayoutApply(await importOriginal())
)
vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeLayoutClientWithTestFrames(await importOriginal())
)

describe('Reopen Closed Tab after an explorer rename', () => {
  let main: TabsDrawnFromMain
  let root: string
  let worktreeId: string

  beforeEach(async () => {
    useAppStore.setState(useAppStore.getInitialState(), true)
    main = await drawTabsFromMain(useAppStore)
    root = mkdtempSync(join(tmpdir(), 'orca-explorer-rename-'))
    worktreeId = `repo-1::${root}`
    useAppStore.setState({
      activeWorktreeId: worktreeId,
      repos: [{ id: 'repo-1', path: root, displayName: 'repo', badgeColor: '#000', addedAt: 0 }],
      worktreesByRepo: {
        'repo-1': [makeWorktree({ id: worktreeId, repoId: 'repo-1', path: root })]
      }
    })
    vi.stubGlobal('api', {
      fs: {
        rename: async ({ oldPath, newPath }: { oldPath: string; newPath: string }) => {
          renameSync(oldPath, newPath)
        }
      }
    })
  })

  afterEach(() => {
    main.close()
    clearFileExplorerUndoHistory()
    vi.unstubAllGlobals()
    rmSync(root, { recursive: true, force: true })
  })

  async function openAndCloseDocument(relativePath: string): Promise<void> {
    const filePath = join(root, relativePath)
    mkdirSync(join(filePath, '..'), { recursive: true })
    writeFileSync(filePath, '# doc\n')
    useAppStore.getState().openFile(
      {
        filePath,
        relativePath,
        worktreeId,
        runtimeEnvironmentId: null,
        language: 'markdown',
        mode: 'edit'
      },
      { suppressActiveRuntimeFallback: true }
    )
    await main.settle()
    useAppStore.getState().closeFile(useAppStore.getState().openFiles[0].id)
    await main.settle()
  }

  async function renameInExplorer(relativePath: string, newName: string): Promise<void> {
    await act(async () => {
      await renameFileOnDisk({
        oldPath: join(root, relativePath),
        newName,
        worktreeId,
        worktreePath: root,
        operationOwner: getFileExplorerOperationOwner(worktreeId)
      })
    })
    await main.settle()
  }

  async function reopened(): Promise<
    { relativePath: string; language: string; onDisk: boolean }[]
  > {
    const tabs: Awaited<ReturnType<typeof reopened>> = []
    while (useAppStore.getState().reopenClosedTab(worktreeId)) {
      await main.settle()
      const tab = useAppStore.getState().openFiles.at(-1)!
      tabs.push({
        relativePath: tab.relativePath,
        language: tab.language,
        onDisk: existsSync(tab.filePath)
      })
    }
    return tabs
  }

  it.each([
    {
      name: 'a renamed file under its new path and language',
      closed: ['docs/a.md'],
      rename: { from: 'docs/a.md', to: 'a.ts' },
      reopened: [{ relativePath: 'docs/a.ts', language: 'typescript', onDisk: true }]
    },
    {
      name: 'files inside a renamed folder, and not a folder that only shares its prefix',
      closed: ['docs/a.md', 'docs/sub/c.md', 'docs-old/d.md'],
      rename: { from: 'docs', to: 'guides' },
      reopened: [
        { relativePath: 'docs-old/d.md', language: 'markdown', onDisk: true },
        { relativePath: 'guides/sub/c.md', language: 'markdown', onDisk: true },
        { relativePath: 'guides/a.md', language: 'markdown', onDisk: true }
      ]
    },
    {
      name: 'a file the rename did not touch',
      closed: ['docs/a.md', 'notes/n.md'],
      rename: { from: 'docs/a.md', to: 'b.md' },
      reopened: [
        { relativePath: 'notes/n.md', language: 'markdown', onDisk: true },
        { relativePath: 'docs/b.md', language: 'markdown', onDisk: true }
      ]
    }
  ])('reopens $name', async ({ closed, rename, reopened: expected }) => {
    for (const relativePath of closed) {
      await openAndCloseDocument(relativePath)
    }
    await renameInExplorer(rename.from, rename.to)

    expect(await reopened()).toEqual(expected)
  })

  it.each(['unstaged', 'staged'] as const)(
    'reopens a closed %s diff as a diff beside the renamed edit tab that stayed open',
    async (diffSource) => {
      const filePath = join(root, 'docs/a.md')
      mkdirSync(join(filePath, '..'), { recursive: true })
      writeFileSync(filePath, '# doc\n')
      const store = useAppStore.getState()
      store.openFile(
        { filePath, relativePath: 'docs/a.md', worktreeId, language: 'markdown', mode: 'edit' },
        { suppressActiveRuntimeFallback: true }
      )
      store.openDiff(worktreeId, filePath, 'docs/a.md', 'markdown', diffSource === 'staged', {
        suppressActiveRuntimeFallback: true
      })
      await main.settle()
      const diffId = useAppStore.getState().openFiles.find((f) => f.mode === 'diff')!.id
      useAppStore.getState().closeFile(diffId)
      await main.settle()

      await renameInExplorer('docs/a.md', 'b.md')
      expect(useAppStore.getState().reopenClosedTab(worktreeId)).toBe(true)
      await main.settle()

      const { openFiles, activeFileId } = useAppStore.getState()
      expect(openFiles.map((f) => [f.mode, f.relativePath, f.diffSource])).toEqual([
        ['edit', 'docs/b.md', undefined],
        ['diff', 'docs/b.md', diffSource]
      ])
      expect(openFiles.find((f) => f.id === activeFileId)?.mode).toBe('diff')
    }
  )

  it('reopens the old path again once the rename is undone', async () => {
    await openAndCloseDocument('docs/a.md')
    await renameInExplorer('docs/a.md', 'b.md')
    await act(async () => {
      await undoFileExplorer()
    })

    expect(await reopened()).toEqual([
      { relativePath: 'docs/a.md', language: 'markdown', onDisk: true }
    ])
  })
})
