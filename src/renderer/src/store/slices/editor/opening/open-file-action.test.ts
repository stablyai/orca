import { afterEach, expect, it, vi } from 'vitest'
import { createEditorTabsStore } from '../editor-slice-test-harness'
import { mayShareEditorBackingFile } from '../file-ids/editor-file-ids'
import { resolveEditorLinkOpenPlacement } from '../tabs/editor-open-target-group'
import { provideLayoutFrameWorkspaces } from '@/runtime/workspace-layout/frames/layout-frame-workspaces'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import type { OpenFile } from '../types/open-file'
import type { OpenFileOptions } from '../types/editor-files-slice'
import type { LinkPlacementState } from '@/lib/links/placement/link-open-intent'
import type { PublishedWorkspaceLayout } from '../../../../../../shared/workspace-layout/published-layout/workspace-layout-published'

afterEach(() => vi.unstubAllGlobals())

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

const FRAME_WS = 'repo-a::/ws/alpha'
const FRAME_FILE = '/ws/alpha/notes.excalidraw'

/** The main window's own view: only the chat group, no file tab. */
const placementState = (): LinkPlacementState =>
  ({
    groupsByWorktree: {
      [FRAME_WS]: [
        { id: 'grp-chat', worktreeId: FRAME_WS, activeTabId: 'tab-chat', tabOrder: ['tab-chat'] }
      ]
    },
    unifiedTabsByWorktree: {
      [FRAME_WS]: [
        {
          id: 'tab-chat',
          entityId: 'session-1',
          groupId: 'grp-chat',
          worktreeId: FRAME_WS,
          contentType: 'agent-session',
          label: 'Chat',
          customLabel: null,
          color: null,
          sortOrder: 0,
          createdAt: 1
        }
      ]
    },
    layoutByWorktree: { [FRAME_WS]: { type: 'leaf', groupId: 'grp-chat' } }
  }) as unknown as LinkPlacementState

/** Main's frame: the file's tab lives in a group this window does not draw. */
const frameWithFileElsewhere: PublishedWorkspaceLayout = {
  worktreeId: FRAME_WS,
  groups: [
    { id: 'grp-chat', tabIds: ['tab-chat'] },
    { id: 'grp-file', tabIds: ['tab-file'] }
  ],
  groupLayout: {
    type: 'split',
    direction: 'horizontal',
    first: { type: 'leaf', groupId: 'grp-chat' },
    second: { type: 'leaf', groupId: 'grp-file' }
  },
  tabs: [
    {
      id: 'tab-chat',
      kind: 'agent-session',
      entityId: 'session-1',
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      createdAt: 1,
      customTitle: null,
      color: null
    },
    {
      id: 'tab-file',
      kind: 'editor',
      entityId: FRAME_FILE,
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      createdAt: 2,
      customTitle: null,
      color: null
    }
  ],
  editorFiles: [],
  browserTabs: []
}

it('a link to a file whose tab moved to another window opens no split beside the chat', () => {
  const stop = provideLayoutFrameWorkspaces(() => frameWithFileElsewhere)
  try {
    expect(
      resolveEditorLinkOpenPlacement(
        placementState(),
        FRAME_WS,
        { workspaceId: FRAME_WS, sourceTabId: 'tab-chat', hostId: null },
        FRAME_FILE,
        'edit'
      )
    ).toEqual({ kind: 'default' })
  } finally {
    stop()
  }
})
