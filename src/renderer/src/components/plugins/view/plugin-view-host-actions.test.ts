import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { publishBots } from '@/lib/bot-catalog-snapshot'
import { makeTestBot } from '../../../../../shared/bots/bot.test-fixture'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { useCustomEditorViewStore } from '@/store/plugins/file-editors/plugin-custom-editors'
import { closeWorkspaceFile, openFolderWorkspace } from './plugin-view-host-actions'

const REPO = 'repo-1'
const WORKTREE_A = `${REPO}::/work/a`
const WORKTREE_B = `${REPO}::/work/b`
const FOLDER = 'folder-f'

function seedVisitedWorktrees(): void {
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.setState({
    activeView: 'terminal',
    worktreesByRepo: {
      [REPO]: [
        makeWorktree({ id: WORKTREE_A, repoId: REPO, path: '/work/a' }),
        makeWorktree({ id: WORKTREE_B, repoId: REPO, path: '/work/b' })
      ]
    },
    folderWorkspaces: [makeFolderWorkspace({ id: FOLDER, folderPath: '/work/f' })]
  })
  for (const worktreeId of [WORKTREE_A, WORKTREE_B]) {
    useAppStore.getState().setActiveWorktree(worktreeId)
    useAppStore.getState().recordWorktreeVisit(worktreeId)
  }
}

function openFolder() {
  return openFolderWorkspace({
    kind: 'open-folder-workspace',
    requestId: 'request-1',
    folderWorkspaceId: FOLDER
  })
}

describe('openFolderWorkspace', () => {
  beforeEach(seedVisitedWorktrees)
  afterEach(() => publishBots([]))

  it('records the folder in back/forward history so Back returns to the previous workspace', () => {
    expect(openFolder()).toEqual({ requestId: 'request-1', ok: true })

    const opened = useAppStore.getState()
    expect(opened.activeWorktreeId).toBe(folderWorkspaceKey(FOLDER))
    expect(opened.worktreeNavHistory.at(-1)).toBe(folderWorkspaceKey(FOLDER))

    opened.goBackWorktree()

    const back = useAppStore.getState()
    expect(back.activeWorktreeId).toBe(WORKTREE_B)
    expect(back.worktreeNavHistory[back.worktreeNavHistoryIndex]).toBe(WORKTREE_B)
  })

  it('fails the call when the folder path is blocked', async () => {
    vi.stubGlobal('window', {
      api: {
        folderWorkspaces: {
          getPathStatus: async () => ({ path: '/work/f', exists: false, reason: 'missing' })
        }
      }
    })
    try {
      await useAppStore
        .getState()
        .fetchFolderWorkspacePathStatus(
          { scope: 'folder-workspace', folderWorkspaceId: FOLDER },
          { runtimeEnvironmentId: null }
        )

      expect(openFolder()).toMatchObject({
        requestId: 'request-1',
        ok: false,
        code: 'action_failed'
      })
      expect(useAppStore.getState().activeWorktreeId).toBe(WORKTREE_B)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it("opens a bot's empty Home as the bot's page, without seeding a terminal", () => {
    publishBots([makeTestBot({ folderWorkspaceId: FOLDER })])

    expect(openFolder()).toEqual({ requestId: 'request-1', ok: true })

    const opened = useAppStore.getState()
    expect(opened.activeWorktreeId).toBe(folderWorkspaceKey(FOLDER))
    expect(opened.unifiedTabsByWorktree[folderWorkspaceKey(FOLDER)] ?? []).toHaveLength(0)
  })
})

function makeOpenFile(
  overrides: Partial<OpenFile> & { id: string; relativePath: string }
): OpenFile {
  return {
    filePath: `/work/a/${overrides.relativePath}`,
    worktreeId: WORKTREE_A,
    language: 'typescript',
    isDirty: false,
    mode: 'edit',
    ...overrides
  }
}

function makeUnifiedTab(file: OpenFile, overrides?: Partial<Tab>): Tab {
  return {
    id: `tab:${file.id}`,
    entityId: file.id,
    groupId: 'group-1',
    worktreeId: file.worktreeId,
    contentType: file.mode === 'diff' ? 'diff' : 'editor',
    label: file.relativePath,
    isPinned: false,
    isPreview: false,
    createdAt: 1,
    ...overrides
  }
}

function seedFilesInWorktreeA(files: OpenFile[], pinnedIds: ReadonlySet<string> = new Set()): void {
  const tabs = files.map((file) => makeUnifiedTab(file, { isPinned: pinnedIds.has(file.id) }))
  useAppStore.setState({
    openFiles: files,
    activeFileId: files[0]?.id ?? null,
    activeTabType: files.length > 0 ? 'editor' : 'terminal',
    unifiedTabsByWorktree: { [WORKTREE_A]: tabs },
    groupsByWorktree: {
      [WORKTREE_A]: [
        {
          id: 'group-1',
          worktreeId: WORKTREE_A,
          activeTabId: tabs[0]?.id ?? null,
          tabOrder: tabs.map((t) => t.id),
          recentTabIds: tabs.map((t) => t.id)
        }
      ]
    }
  })
}

describe('closeWorkspaceFile', () => {
  beforeEach(() => {
    seedVisitedWorktrees()
    useCustomEditorViewStore.setState({ choiceByFileId: {} })
    vi.stubGlobal('window', {
      api: {
        runtime: {
          call: async () => ({
            ok: true,
            result: { ok: false, code: 'workspace_not_found', frameSeq: 0 }
          })
        }
      }
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('closes an open edit tab and returns { ok: true, closed: true }', async () => {
    const editFile = makeOpenFile({ id: '/work/a/src/App.tsx', relativePath: 'src/App.tsx' })
    seedFilesInWorktreeA([editFile])

    const reply = closeWorkspaceFile({
      kind: 'close-file',
      requestId: 'req-1',
      worktreeId: WORKTREE_A,
      relativePath: 'src/App.tsx'
    })

    expect(reply).toEqual({ requestId: 'req-1', ok: true, closed: true })
    await vi.waitFor(() => {
      expect(useAppStore.getState().openFiles).toEqual([])
      expect(useAppStore.getState().unifiedTabsByWorktree[WORKTREE_A] ?? []).toEqual([])
    })
  })

  it('closes only the diff tab when mode is diff, leaving the edit tab open', async () => {
    const editFile = makeOpenFile({
      id: '/work/a/src/App.tsx',
      relativePath: 'src/App.tsx',
      mode: 'edit'
    })
    const diffFile = makeOpenFile({
      id: 'diff::/work/a/src/App.tsx',
      relativePath: 'src/App.tsx',
      mode: 'diff'
    })
    seedFilesInWorktreeA([editFile, diffFile])

    const reply = closeWorkspaceFile({
      kind: 'close-file',
      requestId: 'req-2',
      worktreeId: WORKTREE_A,
      relativePath: 'src/App.tsx',
      mode: 'diff'
    })

    expect(reply).toEqual({ requestId: 'req-2', ok: true, closed: true })
    await vi.waitFor(() => {
      expect(useAppStore.getState().openFiles.map((f) => f.id)).toEqual([editFile.id])
    })
  })

  it('closes only the edit tab when mode is edit, leaving the diff tab open', async () => {
    const editFile = makeOpenFile({
      id: '/work/a/src/App.tsx',
      relativePath: 'src/App.tsx',
      mode: 'edit'
    })
    const diffFile = makeOpenFile({
      id: 'diff::/work/a/src/App.tsx',
      relativePath: 'src/App.tsx',
      mode: 'diff'
    })
    seedFilesInWorktreeA([editFile, diffFile])

    const reply = closeWorkspaceFile({
      kind: 'close-file',
      requestId: 'req-3',
      worktreeId: WORKTREE_A,
      relativePath: 'src/App.tsx',
      mode: 'edit'
    })

    expect(reply).toEqual({ requestId: 'req-3', ok: true, closed: true })
    await vi.waitFor(() => {
      expect(useAppStore.getState().openFiles.map((f) => f.id)).toEqual([diffFile.id])
    })
  })

  it('closes both edit and diff tabs when mode is omitted', async () => {
    const editFile = makeOpenFile({
      id: '/work/a/src/App.tsx',
      relativePath: 'src/App.tsx',
      mode: 'edit'
    })
    const diffFile = makeOpenFile({
      id: 'diff::/work/a/src/App.tsx',
      relativePath: 'src/App.tsx',
      mode: 'diff'
    })
    seedFilesInWorktreeA([editFile, diffFile])

    const reply = closeWorkspaceFile({
      kind: 'close-file',
      requestId: 'req-4',
      worktreeId: WORKTREE_A,
      relativePath: 'src/App.tsx'
    })

    expect(reply).toEqual({ requestId: 'req-4', ok: true, closed: true })
    await vi.waitFor(() => {
      expect(useAppStore.getState().openFiles).toEqual([])
    })
  })

  it('closes a custom plugin editor tab', async () => {
    const customFile = makeOpenFile({
      id: '/work/a/diagrams/flow.excalidraw',
      relativePath: 'diagrams/flow.excalidraw',
      mode: 'edit'
    })
    seedFilesInWorktreeA([customFile])
    useCustomEditorViewStore.getState().setChoice(customFile.id, 'acme.draw/canvas')

    const reply = closeWorkspaceFile({
      kind: 'close-file',
      requestId: 'req-5',
      worktreeId: WORKTREE_A,
      relativePath: 'diagrams/flow.excalidraw',
      mode: 'edit'
    })

    expect(reply).toEqual({ requestId: 'req-5', ok: true, closed: true })
    await vi.waitFor(() => {
      expect(useAppStore.getState().openFiles).toEqual([])
    })
  })

  it('returns { ok: true, closed: false } when no matching tab is open', () => {
    const otherFile = makeOpenFile({ id: '/work/a/src/Other.tsx', relativePath: 'src/Other.tsx' })
    seedFilesInWorktreeA([otherFile])

    const reply = closeWorkspaceFile({
      kind: 'close-file',
      requestId: 'req-6',
      worktreeId: WORKTREE_A,
      relativePath: 'src/Missing.tsx'
    })

    expect(reply).toEqual({ requestId: 'req-6', ok: true, closed: false })
    expect(useAppStore.getState().openFiles.map((f) => f.id)).toEqual([otherFile.id])
  })

  it('refuses dirty tabs (isDirty, editorDrafts, or frameEditorDraftsByFileId) without closing anything', () => {
    const cleanDiff = makeOpenFile({
      id: 'diff::/work/a/src/App.tsx',
      relativePath: 'src/App.tsx',
      mode: 'diff'
    })
    const dirtyEdit = makeOpenFile({
      id: '/work/a/src/App.tsx',
      relativePath: 'src/App.tsx',
      mode: 'edit',
      isDirty: true
    })
    seedFilesInWorktreeA([cleanDiff, dirtyEdit])

    expect(
      closeWorkspaceFile({
        kind: 'close-file',
        requestId: 'req-7a',
        worktreeId: WORKTREE_A,
        relativePath: 'src/App.tsx'
      })
    ).toMatchObject({ requestId: 'req-7a', ok: false, code: 'unsaved_changes' })
    expect(useAppStore.getState().openFiles.map((f) => f.id)).toEqual([cleanDiff.id, dirtyEdit.id])

    const draftEdit = makeOpenFile({
      id: '/work/a/src/Draft.tsx',
      relativePath: 'src/Draft.tsx',
      mode: 'edit'
    })
    seedFilesInWorktreeA([draftEdit])
    useAppStore.setState({ editorDrafts: { [draftEdit.id]: 'unsaved text' } })
    expect(
      closeWorkspaceFile({
        kind: 'close-file',
        requestId: 'req-7b',
        worktreeId: WORKTREE_A,
        relativePath: 'src/Draft.tsx'
      })
    ).toMatchObject({ requestId: 'req-7b', ok: false, code: 'unsaved_changes' })
    expect(useAppStore.getState().openFiles.map((f) => f.id)).toEqual([draftEdit.id])

    const frameDraftEdit = makeOpenFile({
      id: '/work/a/src/FrameDraft.tsx',
      relativePath: 'src/FrameDraft.tsx',
      mode: 'edit'
    })
    seedFilesInWorktreeA([frameDraftEdit])
    useAppStore.setState({
      editorDrafts: {},
      frameEditorDraftsByFileId: {
        [frameDraftEdit.id]: { draft: { dirtyDraftContent: 'frame draft' }, locallyEdited: true }
      }
    })
    expect(
      closeWorkspaceFile({
        kind: 'close-file',
        requestId: 'req-7c',
        worktreeId: WORKTREE_A,
        relativePath: 'src/FrameDraft.tsx'
      })
    ).toMatchObject({ requestId: 'req-7c', ok: false, code: 'unsaved_changes' })
    expect(useAppStore.getState().openFiles.map((f) => f.id)).toEqual([frameDraftEdit.id])
  })

  it('refuses pinned tabs without closing anything', () => {
    const cleanDiff = makeOpenFile({
      id: 'diff::/work/a/src/App.tsx',
      relativePath: 'src/App.tsx',
      mode: 'diff'
    })
    const pinnedEdit = makeOpenFile({
      id: '/work/a/src/App.tsx',
      relativePath: 'src/App.tsx',
      mode: 'edit'
    })
    seedFilesInWorktreeA([cleanDiff, pinnedEdit], new Set([pinnedEdit.id]))

    const reply = closeWorkspaceFile({
      kind: 'close-file',
      requestId: 'req-8',
      worktreeId: WORKTREE_A,
      relativePath: 'src/App.tsx'
    })

    expect(reply).toMatchObject({ requestId: 'req-8', ok: false, code: 'tab_pinned' })
    expect(useAppStore.getState().openFiles.map((f) => f.id)).toEqual([cleanDiff.id, pinnedEdit.id])
  })

  it('returns workspace_not_found for an unknown workspace', () => {
    const reply = closeWorkspaceFile({
      kind: 'close-file',
      requestId: 'req-9',
      worktreeId: 'repo-1::/work/missing',
      relativePath: 'src/App.tsx'
    })

    expect(reply).toMatchObject({ requestId: 'req-9', ok: false, code: 'workspace_not_found' })
  })
})
