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
import {
  _resetPendingTabsForTests,
  beginPendingTab
} from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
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
    customLabel: null,
    color: null,
    sortOrder: 0,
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
    useCustomEditorViewStore.setState({ choices: {} })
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
    _resetPendingTabsForTests()
    vi.unstubAllGlobals()
  })

  it('closes an open edit tab and returns { ok: true, closed: true }', async () => {
    const editFile = makeOpenFile({ id: '/work/a/src/App.tsx', relativePath: 'src/App.tsx' })
    seedFilesInWorktreeA([editFile])

    const reply = await closeWorkspaceFile({
      kind: 'close-file',
      requestId: 'req-1',
      worktreeId: WORKTREE_A,
      relativePath: 'src/App.tsx'
    })

    expect(reply).toEqual({ requestId: 'req-1', ok: true, closed: true })
    expect(useAppStore.getState().openFiles).toEqual([])
    expect(useAppStore.getState().unifiedTabsByWorktree[WORKTREE_A] ?? []).toEqual([])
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

    const reply = await closeWorkspaceFile({
      kind: 'close-file',
      requestId: 'req-2',
      worktreeId: WORKTREE_A,
      relativePath: 'src/App.tsx',
      mode: 'diff'
    })

    expect(reply).toEqual({ requestId: 'req-2', ok: true, closed: true })
    expect(useAppStore.getState().openFiles.map((f) => f.id)).toEqual([editFile.id])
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

    const reply = await closeWorkspaceFile({
      kind: 'close-file',
      requestId: 'req-3',
      worktreeId: WORKTREE_A,
      relativePath: 'src/App.tsx',
      mode: 'edit'
    })

    expect(reply).toEqual({ requestId: 'req-3', ok: true, closed: true })
    expect(useAppStore.getState().openFiles.map((f) => f.id)).toEqual([diffFile.id])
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

    const reply = await closeWorkspaceFile({
      kind: 'close-file',
      requestId: 'req-4',
      worktreeId: WORKTREE_A,
      relativePath: 'src/App.tsx'
    })

    expect(reply).toEqual({ requestId: 'req-4', ok: true, closed: true })
    expect(useAppStore.getState().openFiles).toEqual([])
  })

  it('closes a custom plugin editor tab', async () => {
    const customFile = makeOpenFile({
      id: '/work/a/diagrams/flow.excalidraw',
      relativePath: 'diagrams/flow.excalidraw',
      mode: 'edit'
    })
    seedFilesInWorktreeA([customFile])
    useCustomEditorViewStore.getState().setChoice(customFile.id, 'acme.draw/canvas')

    const reply = await closeWorkspaceFile({
      kind: 'close-file',
      requestId: 'req-5',
      worktreeId: WORKTREE_A,
      relativePath: 'diagrams/flow.excalidraw',
      mode: 'edit'
    })

    expect(reply).toEqual({ requestId: 'req-5', ok: true, closed: true })
    expect(useAppStore.getState().openFiles).toEqual([])
  })

  it('returns { ok: true, closed: false } when no matching tab is open', async () => {
    const otherFile = makeOpenFile({ id: '/work/a/src/Other.tsx', relativePath: 'src/Other.tsx' })
    seedFilesInWorktreeA([otherFile])

    const reply = await closeWorkspaceFile({
      kind: 'close-file',
      requestId: 'req-6',
      worktreeId: WORKTREE_A,
      relativePath: 'src/Missing.tsx'
    })

    expect(reply).toEqual({ requestId: 'req-6', ok: true, closed: false })
    expect(useAppStore.getState().openFiles.map((f) => f.id)).toEqual([otherFile.id])
  })

  it('refuses dirty tabs (isDirty, editorDrafts, or frameEditorDraftsByFileId) without closing anything', async () => {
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
      await closeWorkspaceFile({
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
      await closeWorkspaceFile({
        kind: 'close-file',
        requestId: 'req-7b',
        worktreeId: WORKTREE_A,
        relativePath: 'src/Draft.tsx'
      })
    ).toMatchObject({ requestId: 'req-7b', ok: false, code: 'unsaved_changes' })
    expect(useAppStore.getState().openFiles.map((f) => f.id)).toEqual([draftEdit.id])

    const frameDirtyDraftEdit = makeOpenFile({
      id: '/work/a/src/FrameDirtyDraft.tsx',
      relativePath: 'src/FrameDirtyDraft.tsx',
      mode: 'edit'
    })
    seedFilesInWorktreeA([frameDirtyDraftEdit])
    useAppStore.setState({
      editorDrafts: {},
      frameEditorDraftsByFileId: {
        [frameDirtyDraftEdit.id]: { draft: { dirtyDraftContent: 'edited' }, locallyEdited: false }
      }
    })
    expect(
      await closeWorkspaceFile({
        kind: 'close-file',
        requestId: 'req-7c',
        worktreeId: WORKTREE_A,
        relativePath: 'src/FrameDirtyDraft.tsx'
      })
    ).toMatchObject({ requestId: 'req-7c', ok: false, code: 'unsaved_changes' })
    expect(useAppStore.getState().openFiles.map((f) => f.id)).toEqual([frameDirtyDraftEdit.id])
  })

  it('closes a clean file after edit-then-undo when frameEditorDraftsByFileId has draft: null and locallyEdited: true', async () => {
    const undoneFile = makeOpenFile({
      id: '/work/a/src/UndoneEdit.tsx',
      relativePath: 'src/UndoneEdit.tsx',
      mode: 'edit'
    })
    seedFilesInWorktreeA([undoneFile])
    useAppStore.setState({
      editorDrafts: {},
      frameEditorDraftsByFileId: {
        [undoneFile.id]: { draft: null, locallyEdited: true }
      }
    })

    const reply = await closeWorkspaceFile({
      kind: 'close-file',
      requestId: 'req-7d',
      worktreeId: WORKTREE_A,
      relativePath: 'src/UndoneEdit.tsx'
    })

    expect(reply).toEqual({ requestId: 'req-7d', ok: true, closed: true })
    expect(useAppStore.getState().openFiles).toEqual([])
  })

  it('closes a clean file after edit-then-undo when frameEditorDraftsByFileId retains a historical dirtyDraftContent with locallyEdited: true', async () => {
    const undoneFile = makeOpenFile({
      id: '/work/a/src/UndoneHistoricalFrame.tsx',
      relativePath: 'src/UndoneHistoricalFrame.tsx',
      mode: 'edit'
    })
    seedFilesInWorktreeA([undoneFile])
    useAppStore.setState({
      editorDrafts: {},
      frameEditorDraftsByFileId: {
        [undoneFile.id]: {
          draft: { dirtyDraftContent: 'historical frame draft' },
          locallyEdited: true
        }
      }
    })

    const reply = await closeWorkspaceFile({
      kind: 'close-file',
      requestId: 'req-7e',
      worktreeId: WORKTREE_A,
      relativePath: 'src/UndoneHistoricalFrame.tsx'
    })

    expect(reply).toEqual({ requestId: 'req-7e', ok: true, closed: true })
    expect(useAppStore.getState().openFiles).toEqual([])
  })

  it('preserves a late desktop edit made while closeTabs is in flight, restores via openEditorTab, and returns unsaved_changes', async () => {
    const lateFile = makeOpenFile({
      id: '/work/a/src/LateEdit.tsx',
      relativePath: 'src/LateEdit.tsx',
      mode: 'edit'
    })
    seedFilesInWorktreeA([lateFile])
    const tabId = `tab:${lateFile.id}`

    let releaseClose!: () => void
    const closeGate = new Promise<void>((resolve) => {
      releaseClose = resolve
    })
    const commands: { type?: string; fileId?: string; tabIds?: string[] }[] = []
    vi.stubGlobal('window', {
      api: {
        runtime: {
          call: async (req: {
            method?: string
            params?: { command?: { type?: string; fileId?: string; tabIds?: string[] } }
          }) => {
            if (req.method === 'layout.apply' && req.params?.command) {
              commands.push(req.params.command)
              if (req.params.command.type === 'closeTabs') {
                await closeGate
                useAppStore.setState({
                  unifiedTabsByWorktree: { [WORKTREE_A]: [] }
                })
                return {
                  ok: true,
                  result: { ok: true, frameSeq: 0, result: { closed: [tabId] } }
                }
              }
              if (req.params.command.type === 'openEditorTab') {
                return {
                  ok: true,
                  result: { ok: true, frameSeq: 0, result: { tabId: 'restored-tab' } }
                }
              }
            }
            return {
              ok: true,
              result: { ok: false, code: 'workspace_not_found', frameSeq: 0 }
            }
          }
        }
      }
    })

    const pendingReply = closeWorkspaceFile({
      kind: 'close-file',
      requestId: 'req-late-edit',
      worktreeId: WORKTREE_A,
      relativePath: 'src/LateEdit.tsx'
    })

    await Promise.resolve()
    useAppStore.getState().setEditorDraft(lateFile.id, 'typed while close was in flight')
    releaseClose()

    await expect(pendingReply).resolves.toMatchObject({
      requestId: 'req-late-edit',
      ok: false,
      code: 'unsaved_changes'
    })
    expect(useAppStore.getState().editorDrafts[lateFile.id]).toBe('typed while close was in flight')
    expect(useAppStore.getState().openFiles.some((f) => f.id === lateFile.id)).toBe(true)
    expect(commands.some((cmd) => cmd.type === 'openEditorTab' && cmd.fileId === lateFile.id)).toBe(
      true
    )
  })

  it('closes a clean file whose frameEditorDraftsByFileId baseline has draft: null and locallyEdited: false', async () => {
    const cleanFile = makeOpenFile({
      id: '/work/a/src/CleanBaseline.tsx',
      relativePath: 'src/CleanBaseline.tsx',
      mode: 'edit'
    })
    seedFilesInWorktreeA([cleanFile])
    useAppStore.setState({
      editorDrafts: {},
      frameEditorDraftsByFileId: {
        [cleanFile.id]: { draft: null, locallyEdited: false }
      }
    })

    const reply = await closeWorkspaceFile({
      kind: 'close-file',
      requestId: 'req-clean-baseline',
      worktreeId: WORKTREE_A,
      relativePath: 'src/CleanBaseline.tsx'
    })

    expect(reply).toEqual({ requestId: 'req-clean-baseline', ok: true, closed: true })
    expect(useAppStore.getState().openFiles).toEqual([])
  })

  it('matches paths case-insensitively on forward-slash Windows drive roots', async () => {
    const winWorktree = `${REPO}::C:/work/a`
    useAppStore.setState({
      worktreesByRepo: {
        [REPO]: [makeWorktree({ id: winWorktree, repoId: REPO, path: 'C:/work/a' })]
      }
    })
    const winFile = makeOpenFile({
      id: 'C:/work/a/src/App.tsx',
      filePath: 'C:/work/a/src/App.tsx',
      relativePath: 'src/App.tsx',
      worktreeId: winWorktree
    })
    const tab = makeUnifiedTab(winFile)
    useAppStore.setState({
      openFiles: [winFile],
      activeFileId: winFile.id,
      activeTabType: 'editor',
      unifiedTabsByWorktree: { [winWorktree]: [tab] },
      groupsByWorktree: {
        [winWorktree]: [
          {
            id: 'group-1',
            worktreeId: winWorktree,
            activeTabId: tab.id,
            tabOrder: [tab.id],
            recentTabIds: [tab.id]
          }
        ]
      }
    })

    const reply = await closeWorkspaceFile({
      kind: 'close-file',
      requestId: 'req-win-slash',
      worktreeId: winWorktree,
      relativePath: 'src/app.tsx'
    })

    expect(reply).toEqual({ requestId: 'req-win-slash', ok: true, closed: true })
    expect(useAppStore.getState().openFiles).toEqual([])
  })

  it('keeps WSL UNC roots case-sensitive while matching non-WSL UNC roots case-insensitively', async () => {
    const wslRoot = '\\\\wsl.localhost\\Ubuntu\\work'
    const wslWorktree = `${REPO}::${wslRoot}`
    const uncRoot = '\\\\fileserver\\share\\work'
    const uncWorktree = `${REPO}::${uncRoot}`
    useAppStore.setState({
      worktreesByRepo: {
        [REPO]: [
          makeWorktree({ id: wslWorktree, repoId: REPO, path: wslRoot }),
          makeWorktree({ id: uncWorktree, repoId: REPO, path: uncRoot })
        ]
      }
    })
    const wslFile = makeOpenFile({
      id: `${wslRoot}\\src\\App.tsx`,
      filePath: `${wslRoot}\\src\\App.tsx`,
      relativePath: 'src/App.tsx',
      worktreeId: wslWorktree
    })
    const wslTab = makeUnifiedTab(wslFile)
    const uncFile = makeOpenFile({
      id: `${uncRoot}\\src\\App.tsx`,
      filePath: `${uncRoot}\\src\\App.tsx`,
      relativePath: 'src/App.tsx',
      worktreeId: uncWorktree
    })
    const uncTab = makeUnifiedTab(uncFile)
    useAppStore.setState({
      openFiles: [wslFile, uncFile],
      activeFileId: wslFile.id,
      activeTabType: 'editor',
      unifiedTabsByWorktree: {
        [wslWorktree]: [wslTab],
        [uncWorktree]: [uncTab]
      },
      groupsByWorktree: {
        [wslWorktree]: [
          {
            id: 'group-wsl',
            worktreeId: wslWorktree,
            activeTabId: wslTab.id,
            tabOrder: [wslTab.id],
            recentTabIds: [wslTab.id]
          }
        ],
        [uncWorktree]: [
          {
            id: 'group-unc',
            worktreeId: uncWorktree,
            activeTabId: uncTab.id,
            tabOrder: [uncTab.id],
            recentTabIds: [uncTab.id]
          }
        ]
      }
    })

    const wslMismatch = await closeWorkspaceFile({
      kind: 'close-file',
      requestId: 'req-wsl-case',
      worktreeId: wslWorktree,
      relativePath: 'src/app.tsx'
    })
    expect(wslMismatch).toEqual({ requestId: 'req-wsl-case', ok: true, closed: false })
    expect(useAppStore.getState().openFiles.map((f) => f.id)).toContain(wslFile.id)

    const uncMatch = await closeWorkspaceFile({
      kind: 'close-file',
      requestId: 'req-unc-case',
      worktreeId: uncWorktree,
      relativePath: 'src/app.tsx'
    })
    expect(uncMatch).toEqual({ requestId: 'req-unc-case', ok: true, closed: true })
    expect(useAppStore.getState().openFiles.map((f) => f.id)).toEqual([wslFile.id])
  })

  it('awaits pending layout-owner close settlement and reports close_refused when refused', async () => {
    const editFile = makeOpenFile({
      id: '/work/a/src/PendingRefuse.tsx',
      relativePath: 'src/PendingRefuse.tsx'
    })
    seedFilesInWorktreeA([editFile])
    const tabId = `tab:${editFile.id}`
    const settle = beginPendingTab(tabId, WORKTREE_A, editFile.id, { kind: 'close' })

    let resolved = false
    const pendingReply = Promise.resolve(
      closeWorkspaceFile({
        kind: 'close-file',
        requestId: 'req-pending-refuse',
        worktreeId: WORKTREE_A,
        relativePath: 'src/PendingRefuse.tsx'
      })
    ).then((reply) => {
      resolved = true
      return reply
    })

    await Promise.resolve()
    expect(resolved).toBe(false)

    settle(null)
    await expect(pendingReply).resolves.toMatchObject({
      requestId: 'req-pending-refuse',
      ok: false,
      code: 'close_refused'
    })
  })

  it('awaits pending layout-owner close settlement and reports closed: true once tab is removed', async () => {
    const editFile = makeOpenFile({
      id: '/work/a/src/PendingOk.tsx',
      relativePath: 'src/PendingOk.tsx'
    })
    seedFilesInWorktreeA([editFile])
    const tabId = `tab:${editFile.id}`
    const settle = beginPendingTab(tabId, WORKTREE_A, editFile.id, { kind: 'close' })

    let resolved = false
    const pendingReply = Promise.resolve(
      closeWorkspaceFile({
        kind: 'close-file',
        requestId: 'req-pending-ok',
        worktreeId: WORKTREE_A,
        relativePath: 'src/PendingOk.tsx'
      })
    ).then((reply) => {
      resolved = true
      return reply
    })

    await Promise.resolve()
    expect(resolved).toBe(false)

    useAppStore.setState({
      openFiles: [],
      unifiedTabsByWorktree: { [WORKTREE_A]: [] }
    })
    settle(tabId)
    await expect(pendingReply).resolves.toEqual({
      requestId: 'req-pending-ok',
      ok: true,
      closed: true
    })
  })

  it('awaits both a pending open and the deferred close registered when the open settles', async () => {
    const editFile = makeOpenFile({
      id: '/work/a/src/DeferredClose.tsx',
      relativePath: 'src/DeferredClose.tsx'
    })
    seedFilesInWorktreeA([editFile])
    const tabId = `tab:${editFile.id}`
    const settleOpen = beginPendingTab(tabId, WORKTREE_A, editFile.id, {
      kind: 'open',
      groupId: 'group-1'
    })

    let releaseDeferredClose!: () => void
    const deferredCloseGate = new Promise<void>((resolve) => {
      releaseDeferredClose = resolve
    })
    vi.stubGlobal('window', {
      api: {
        runtime: {
          call: async () => {
            await deferredCloseGate
            return {
              ok: true,
              result: { ok: false, code: 'workspace_not_found', frameSeq: 0 }
            }
          }
        }
      }
    })

    let resolved = false
    const pendingReply = closeWorkspaceFile({
      kind: 'close-file',
      requestId: 'req-deferred-close',
      worktreeId: WORKTREE_A,
      relativePath: 'src/DeferredClose.tsx'
    }).then((reply) => {
      resolved = true
      return reply
    })

    await Promise.resolve()
    expect(resolved).toBe(false)

    settleOpen(tabId)
    await Promise.resolve()
    await Promise.resolve()
    expect(resolved).toBe(false)

    releaseDeferredClose()
    await expect(pendingReply).resolves.toEqual({
      requestId: 'req-deferred-close',
      ok: true,
      closed: true
    })
    expect(useAppStore.getState().openFiles).toEqual([])
  })

  it('refuses pinned tabs without closing anything', async () => {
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

    const reply = await closeWorkspaceFile({
      kind: 'close-file',
      requestId: 'req-8',
      worktreeId: WORKTREE_A,
      relativePath: 'src/App.tsx'
    })

    expect(reply).toMatchObject({ requestId: 'req-8', ok: false, code: 'tab_pinned' })
    expect(useAppStore.getState().openFiles.map((f) => f.id)).toEqual([cleanDiff.id, pinnedEdit.id])
  })

  it('returns workspace_not_found for an unknown workspace', async () => {
    const reply = await closeWorkspaceFile({
      kind: 'close-file',
      requestId: 'req-9',
      worktreeId: 'repo-1::/work/missing',
      relativePath: 'src/App.tsx'
    })

    expect(reply).toMatchObject({ requestId: 'req-9', ok: false, code: 'workspace_not_found' })
  })
})
