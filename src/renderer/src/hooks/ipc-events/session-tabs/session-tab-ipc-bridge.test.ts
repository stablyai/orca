// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import {
  _resetPendingTabsForTests,
  afterPendingTabs,
  beginPendingTab
} from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { SESSION_TAB_CLOSE_FAILED_ERROR } from '../../../../../shared/workspace-layout/client-views/session-tab-close'
import { registerSessionTabIpcBridge } from './session-tab-ipc-bridge'

const WORKTREE_ID = 'repo-1::/work/a'
const FILE_ID = '/work/a/src/App.tsx'
const TAB_ID = `tab:${FILE_ID}`

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

type CloseRequestListener = (request: {
  requestId: string
  tabId: string
  worktreeId: string
  expiresAt?: number
  force?: true
}) => void

let onCloseRequest: CloseRequestListener | undefined
let respondSessionTabClose: ReturnType<typeof vi.fn>
let unsubs: (() => void)[] = []

function seedEditorTab(options?: { isPinned?: boolean; isDirty?: boolean }): void {
  const file: OpenFile = {
    id: FILE_ID,
    filePath: FILE_ID,
    relativePath: 'src/App.tsx',
    worktreeId: WORKTREE_ID,
    language: 'typescript',
    isDirty: options?.isDirty ?? false,
    mode: 'edit'
  }
  const tab: Tab = {
    id: TAB_ID,
    entityId: FILE_ID,
    groupId: 'group-1',
    worktreeId: WORKTREE_ID,
    contentType: 'editor',
    label: 'App.tsx',
    customLabel: null,
    color: null,
    sortOrder: 0,
    isPinned: options?.isPinned ?? true,
    isPreview: false,
    createdAt: 1
  }
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.setState({
    openFiles: [file],
    activeFileId: file.id,
    activeTabType: 'editor',
    unifiedTabsByWorktree: { [WORKTREE_ID]: [tab] },
    groupsByWorktree: {
      [WORKTREE_ID]: [
        {
          id: 'group-1',
          worktreeId: WORKTREE_ID,
          activeTabId: tab.id,
          tabOrder: [tab.id],
          recentTabIds: [tab.id]
        }
      ]
    }
  })
}

describe('registerSessionTabIpcBridge session tab close force flag', () => {
  beforeEach(() => {
    seedEditorTab({ isPinned: true })
    onCloseRequest = undefined
    respondSessionTabClose = vi.fn()
    vi.stubGlobal('window', {
      api: {
        ui: {
          onCloseSessionTab: () => () => {},
          onSessionTabCloseRequest: (listener: CloseRequestListener) => {
            onCloseRequest = listener
            return () => {
              onCloseRequest = undefined
            }
          },
          respondSessionTabClose,
          onMoveSessionTab: () => () => {}
        },
        runtime: {
          call: async () => ({
            ok: true,
            result: { ok: false, code: 'workspace_not_found', frameSeq: 0 }
          })
        }
      }
    })
    registerSessionTabIpcBridge(unsubs)
  })

  afterEach(() => {
    for (const unsub of unsubs) {
      unsub()
    }
    unsubs = []
    _resetPendingTabsForTests()
    vi.unstubAllGlobals()
  })

  it('skips guardPinnedTabClose and responds only after layout-owner close settles when force is true', async () => {
    const requestConfirmSpy = vi.fn()
    useAppStore.setState({ requestPinnedTabCloseConfirm: requestConfirmSpy })

    let releaseClose!: () => void
    const closeGate = new Promise<void>((resolve) => {
      releaseClose = resolve
    })
    vi.stubGlobal('window', {
      api: {
        ui: {
          onCloseSessionTab: () => () => {},
          onSessionTabCloseRequest: (listener: CloseRequestListener) => {
            onCloseRequest = listener
            return () => {
              onCloseRequest = undefined
            }
          },
          respondSessionTabClose,
          onMoveSessionTab: () => () => {}
        },
        runtime: {
          call: async () => {
            await closeGate
            return {
              ok: true,
              result: { ok: false, code: 'workspace_not_found', frameSeq: 0 }
            }
          }
        }
      }
    })
    registerSessionTabIpcBridge(unsubs)

    onCloseRequest?.({
      requestId: 'req-force',
      tabId: TAB_ID,
      worktreeId: WORKTREE_ID,
      force: true
    })

    expect(requestConfirmSpy).not.toHaveBeenCalled()
    await flushMicrotasks()
    expect(respondSessionTabClose).not.toHaveBeenCalled()

    releaseClose()
    await new Promise<(string | null)[]>((resolve) => afterPendingTabs([TAB_ID], resolve))
    await flushMicrotasks()
    expect(respondSessionTabClose).toHaveBeenCalledWith({ requestId: 'req-force' })
    expect(useAppStore.getState().unifiedTabsByWorktree[WORKTREE_ID] ?? []).toEqual([])
  })

  it('reports SESSION_TAB_CLOSE_FAILED_ERROR and leaves the tab open when layout-owner refuses close', async () => {
    seedEditorTab({ isPinned: false, isDirty: false })
    vi.stubGlobal('window', {
      api: {
        ui: {
          onCloseSessionTab: () => () => {},
          onSessionTabCloseRequest: (listener: CloseRequestListener) => {
            onCloseRequest = listener
            return () => {
              onCloseRequest = undefined
            }
          },
          respondSessionTabClose,
          onMoveSessionTab: () => () => {}
        },
        runtime: {
          call: async () => ({
            ok: true,
            result: { ok: false, code: 'tab_pinned', frameSeq: 0 }
          })
        }
      }
    })
    registerSessionTabIpcBridge(unsubs)

    onCloseRequest?.({
      requestId: 'req-refused',
      tabId: TAB_ID,
      worktreeId: WORKTREE_ID
    })

    await new Promise<(string | null)[]>((resolve) => afterPendingTabs([TAB_ID], resolve))
    await flushMicrotasks()
    expect(respondSessionTabClose).toHaveBeenCalledWith({
      requestId: 'req-refused',
      error: SESSION_TAB_CLOSE_FAILED_ERROR
    })
    expect(useAppStore.getState().unifiedTabsByWorktree[WORKTREE_ID]?.map((t) => t.id)).toEqual([
      TAB_ID
    ])
  })

  it('prompts via guardPinnedTabClose when force is omitted on a pinned tab', () => {
    const requestConfirmSpy = vi.fn()
    useAppStore.setState({ requestPinnedTabCloseConfirm: requestConfirmSpy })

    onCloseRequest?.({
      requestId: 'req-prompt',
      tabId: TAB_ID,
      worktreeId: WORKTREE_ID
    })

    expect(requestConfirmSpy).toHaveBeenCalledTimes(1)
    expect(respondSessionTabClose).not.toHaveBeenCalled()
  })

  it('refuses close with editor_tab_has_unsaved_draft when edited while pinned confirmation dialog is open', async () => {
    seedEditorTab({ isPinned: true, isDirty: false })
    let confirmClose: (() => void) | undefined
    useAppStore.setState({
      requestPinnedTabCloseConfirm: (req) => {
        confirmClose = req.onConfirm
      }
    })

    onCloseRequest?.({
      requestId: 'req-edit-during-dialog',
      tabId: TAB_ID,
      worktreeId: WORKTREE_ID
    })

    expect(confirmClose).toBeDefined()
    useAppStore.getState().setEditorDraft(FILE_ID, 'edited while dialog was open')
    confirmClose?.()
    await flushMicrotasks()

    expect(respondSessionTabClose).toHaveBeenCalledWith({
      requestId: 'req-edit-during-dialog',
      error: 'editor_tab_has_unsaved_draft'
    })
    expect(useAppStore.getState().editorDrafts[FILE_ID]).toBe('edited while dialog was open')
    expect(useAppStore.getState().unifiedTabsByWorktree[WORKTREE_ID]?.map((t) => t.id)).toEqual([
      TAB_ID
    ])
  })

  it('refuses non-forced close when editorDrafts has unsaved content for unified tabId or file.id even if isDirty is false', () => {
    seedEditorTab({ isPinned: false, isDirty: false })
    useAppStore.setState({ editorDrafts: { [FILE_ID]: 'unsaved draft' } })

    onCloseRequest?.({
      requestId: 'req-draft-tab-id',
      tabId: TAB_ID,
      worktreeId: WORKTREE_ID
    })
    expect(respondSessionTabClose).toHaveBeenCalledWith({
      requestId: 'req-draft-tab-id',
      error: 'editor_tab_has_unsaved_draft'
    })
    expect(useAppStore.getState().openFiles.map((file) => file.id)).toEqual([FILE_ID])

    respondSessionTabClose.mockClear()
    onCloseRequest?.({
      requestId: 'req-draft-file-id',
      tabId: FILE_ID,
      worktreeId: WORKTREE_ID
    })
    expect(respondSessionTabClose).toHaveBeenCalledWith({
      requestId: 'req-draft-file-id',
      error: 'editor_tab_has_unsaved_draft'
    })
    expect(useAppStore.getState().openFiles.map((file) => file.id)).toEqual([FILE_ID])
  })

  it('refuses non-forced close when frameEditorDraftsByFileId holds dirtyDraftContent with locallyEdited: false', () => {
    seedEditorTab({ isPinned: false, isDirty: false })
    useAppStore.setState({
      editorDrafts: {},
      frameEditorDraftsByFileId: {
        [FILE_ID]: { draft: { dirtyDraftContent: 'edited in frame' }, locallyEdited: false }
      }
    })

    onCloseRequest?.({
      requestId: 'req-frame-draft',
      tabId: TAB_ID,
      worktreeId: WORKTREE_ID
    })

    expect(respondSessionTabClose).toHaveBeenCalledWith({
      requestId: 'req-frame-draft',
      error: 'editor_tab_has_unsaved_draft'
    })
    expect(useAppStore.getState().openFiles.map((file) => file.id)).toEqual([FILE_ID])
  })

  it('closes a clean editor tab when frameEditorDraftsByFileId has draft: null and locallyEdited: true', async () => {
    seedEditorTab({ isPinned: false, isDirty: false })
    useAppStore.setState({
      editorDrafts: {},
      frameEditorDraftsByFileId: {
        [FILE_ID]: { draft: null, locallyEdited: true }
      }
    })

    onCloseRequest?.({
      requestId: 'req-clean-undone',
      tabId: TAB_ID,
      worktreeId: WORKTREE_ID
    })

    expect(respondSessionTabClose).not.toHaveBeenCalled()
    await new Promise<(string | null)[]>((resolve) => afterPendingTabs([TAB_ID], resolve))
    await flushMicrotasks()
    expect(respondSessionTabClose).toHaveBeenCalledWith({ requestId: 'req-clean-undone' })
    expect(useAppStore.getState().unifiedTabsByWorktree[WORKTREE_ID] ?? []).toEqual([])
  })

  it('closes a clean editor tab when frameEditorDraftsByFileId retains historical dirtyDraftContent with locallyEdited: true', async () => {
    seedEditorTab({ isPinned: false, isDirty: false })
    useAppStore.setState({
      editorDrafts: {},
      frameEditorDraftsByFileId: {
        [FILE_ID]: { draft: { dirtyDraftContent: 'historical frame draft' }, locallyEdited: true }
      }
    })

    onCloseRequest?.({
      requestId: 'req-historical-frame-undone',
      tabId: TAB_ID,
      worktreeId: WORKTREE_ID
    })

    await new Promise<(string | null)[]>((resolve) => afterPendingTabs([TAB_ID], resolve))
    await flushMicrotasks()
    expect(respondSessionTabClose).toHaveBeenCalledWith({
      requestId: 'req-historical-frame-undone'
    })
    expect(useAppStore.getState().unifiedTabsByWorktree[WORKTREE_ID] ?? []).toEqual([])
  })

  it('preserves a late desktop edit during in-flight closeTabs on the asToday path and responds with editor_tab_has_unsaved_draft', async () => {
    seedEditorTab({ isPinned: false, isDirty: false })
    let releaseClose!: () => void
    const closeGate = new Promise<void>((resolve) => {
      releaseClose = resolve
    })
    vi.stubGlobal('window', {
      api: {
        ui: {
          onCloseSessionTab: () => () => {},
          onSessionTabCloseRequest: (listener: CloseRequestListener) => {
            onCloseRequest = listener
            return () => {
              onCloseRequest = undefined
            }
          },
          respondSessionTabClose,
          onMoveSessionTab: () => () => {}
        },
        runtime: {
          call: async () => {
            await closeGate
            return {
              ok: true,
              result: { ok: false, code: 'workspace_not_found', frameSeq: 0 }
            }
          }
        }
      }
    })
    registerSessionTabIpcBridge(unsubs)

    onCloseRequest?.({
      requestId: 'req-late-as-today',
      tabId: TAB_ID,
      worktreeId: WORKTREE_ID
    })

    await flushMicrotasks()
    useAppStore.getState().setEditorDraft(FILE_ID, 'late draft before asToday')
    releaseClose()

    await new Promise<(string | null)[]>((resolve) => afterPendingTabs([TAB_ID], resolve))
    await flushMicrotasks()
    expect(respondSessionTabClose).toHaveBeenCalledWith({
      requestId: 'req-late-as-today',
      error: 'editor_tab_has_unsaved_draft'
    })
    expect(useAppStore.getState().editorDrafts[FILE_ID]).toBe('late draft before asToday')
    expect(useAppStore.getState().unifiedTabsByWorktree[WORKTREE_ID]?.map((t) => t.id)).toEqual([
      TAB_ID
    ])
  })

  it('preserves a late desktop edit during in-flight closeTabs on the committed frame-drop path, restores via openEditorTab, and responds with editor_tab_has_unsaved_draft', async () => {
    seedEditorTab({ isPinned: false, isDirty: false })
    let releaseClose!: () => void
    const closeGate = new Promise<void>((resolve) => {
      releaseClose = resolve
    })
    const commands: { type?: string; fileId?: string; tabIds?: string[] }[] = []
    vi.stubGlobal('window', {
      api: {
        ui: {
          onCloseSessionTab: () => () => {},
          onSessionTabCloseRequest: (listener: CloseRequestListener) => {
            onCloseRequest = listener
            return () => {
              onCloseRequest = undefined
            }
          },
          respondSessionTabClose,
          onMoveSessionTab: () => () => {}
        },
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
                  unifiedTabsByWorktree: { [WORKTREE_ID]: [] }
                })
                return {
                  ok: true,
                  result: { ok: true, frameSeq: 0, result: { closed: [TAB_ID] } }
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
    registerSessionTabIpcBridge(unsubs)

    onCloseRequest?.({
      requestId: 'req-late-apply',
      tabId: TAB_ID,
      worktreeId: WORKTREE_ID
    })

    await flushMicrotasks()
    useAppStore.getState().setEditorDraft(FILE_ID, 'late draft before frame drop')
    releaseClose()

    await new Promise<(string | null)[]>((resolve) => afterPendingTabs([TAB_ID], resolve))
    await flushMicrotasks()
    expect(respondSessionTabClose).toHaveBeenCalledWith({
      requestId: 'req-late-apply',
      error: 'editor_tab_has_unsaved_draft'
    })
    expect(useAppStore.getState().editorDrafts[FILE_ID]).toBe('late draft before frame drop')
    expect(useAppStore.getState().openFiles.some((f) => f.id === FILE_ID)).toBe(true)
    expect(commands.some((cmd) => cmd.type === 'openEditorTab' && cmd.fileId === FILE_ID)).toBe(
      true
    )
  })

  it('closes an editor tab with editorDrafts when force is true', async () => {
    seedEditorTab({ isPinned: false, isDirty: false })
    useAppStore.setState({ editorDrafts: { [FILE_ID]: 'unsaved draft' } })

    onCloseRequest?.({
      requestId: 'req-force-draft',
      tabId: TAB_ID,
      worktreeId: WORKTREE_ID,
      force: true
    })

    expect(respondSessionTabClose).not.toHaveBeenCalled()
    await new Promise<(string | null)[]>((resolve) => afterPendingTabs([TAB_ID], resolve))
    await flushMicrotasks()
    expect(respondSessionTabClose).toHaveBeenCalledWith({ requestId: 'req-force-draft' })
    expect(useAppStore.getState().unifiedTabsByWorktree[WORKTREE_ID] ?? []).toEqual([])
  })

  it('records recentlyClosedEditorTabsByWorktree and removes the file from openFiles on workspace_not_found (closeAsToday)', async () => {
    seedEditorTab({ isPinned: false, isDirty: false })

    onCloseRequest?.({
      requestId: 'req-as-today-retire',
      tabId: TAB_ID,
      worktreeId: WORKTREE_ID
    })

    await new Promise<(string | null)[]>((resolve) => afterPendingTabs([TAB_ID], resolve))
    await flushMicrotasks()
    expect(respondSessionTabClose).toHaveBeenCalledWith({ requestId: 'req-as-today-retire' })
    expect(useAppStore.getState().unifiedTabsByWorktree[WORKTREE_ID] ?? []).toEqual([])
    expect(useAppStore.getState().openFiles).toEqual([])
    expect(
      useAppStore
        .getState()
        .recentlyClosedEditorTabsByWorktree[WORKTREE_ID]?.map((entry) => entry.reopenId)
    ).toEqual([FILE_ID])
  })

  it('suppresses editor tab retirement on workspace_not_found when a separate pending tab exists for the same file', async () => {
    seedEditorTab({ isPinned: false, isDirty: false })
    const settleOther = beginPendingTab('tab:other-view', WORKTREE_ID, FILE_ID, {
      kind: 'open',
      groupId: 'group-1'
    })

    onCloseRequest?.({
      requestId: 'req-other-pending',
      tabId: TAB_ID,
      worktreeId: WORKTREE_ID
    })

    await new Promise<(string | null)[]>((resolve) => afterPendingTabs([TAB_ID], resolve))
    await flushMicrotasks()
    expect(respondSessionTabClose).toHaveBeenCalledWith({ requestId: 'req-other-pending' })
    expect(useAppStore.getState().unifiedTabsByWorktree[WORKTREE_ID] ?? []).toEqual([])
    expect(useAppStore.getState().recentlyClosedEditorTabsByWorktree[WORKTREE_ID] ?? []).toEqual([])
    expect(useAppStore.getState().openFiles.map((file) => file.id)).toEqual([FILE_ID])
    settleOther(null)
  })
})
