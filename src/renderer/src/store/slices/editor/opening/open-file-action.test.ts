import { afterEach, expect, it, vi } from 'vitest'
import { editorFileReadState } from '@/components/editor/loading/editor-file-read-state'
import { createEditorTabsStore } from '../editor-slice-test-harness'
import { mayShareEditorBackingFile } from '../file-ids/editor-file-ids'
import type { OpenFile } from '../types/open-file'
import type { OpenFileOptions } from '../types/editor-files-slice'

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

it('requires a scoped grant when a tab with an ordinary grant is reopened', () => {
  const store = createEditorTabsStore()
  const path = '/shared/notes.txt'
  const id = openEdit(store, path, {
    terminalArtifactGrantId: 'ordinary',
    readOnly: true,
    liveTail: true
  })
  const find = () => store.getState().openFiles.find((file) => file.id === id)
  const requested = find()
  expect(requested?.terminalArtifactGrantId).toBe('ordinary')

  expect(openEdit(store, path, { hostAuthorizedPath: true })).toBe(id)
  expect(find()).toMatchObject({ hostAuthorizedPath: true, fileContentReloadNonce: 1 })
  expect(find()?.terminalArtifactGrantId).toBeUndefined()
  expect(
    editorFileReadState({
      isNewest: true,
      live: find(),
      matchesRequest: (file) => file.filePath === path,
      requested,
      requiresLive: true,
      acquisition: null
    })
  ).toBe('owner-changed')

  store.getState().setTerminalArtifactGrant(id, 'ordinary-read-finished-late', undefined)
  expect(find()?.terminalArtifactGrantId).toBeUndefined()
  store.getState().setTerminalArtifactGrant(id, 'scoped', true)
  openEdit(store, path, { terminalArtifactGrantId: 'ordinary-reopen' })
  expect(find()).toMatchObject({
    hostAuthorizedPath: true,
    terminalArtifactGrantId: 'scoped',
    readOnly: true,
    liveTail: true
  })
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
