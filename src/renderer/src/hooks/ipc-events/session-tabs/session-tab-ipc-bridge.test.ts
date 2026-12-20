// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import {
  _resetPendingTabsForTests,
  afterPendingTabs
} from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { registerSessionTabIpcBridge } from './session-tab-ipc-bridge'

const WORKTREE_ID = 'repo-1::/work/a'
const FILE_ID = '/work/a/src/App.tsx'
const TAB_ID = `tab:${FILE_ID}`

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

  it('skips guardPinnedTabClose and closes immediately when force is true', () => {
    const requestConfirmSpy = vi.fn()
    useAppStore.setState({ requestPinnedTabCloseConfirm: requestConfirmSpy })

    onCloseRequest?.({
      requestId: 'req-force',
      tabId: TAB_ID,
      worktreeId: WORKTREE_ID,
      force: true
    })

    expect(requestConfirmSpy).not.toHaveBeenCalled()
    expect(respondSessionTabClose).toHaveBeenCalledWith({ requestId: 'req-force' })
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

  it('refuses non-forced close when frameEditorDraftsByFileId holds dirtyDraftContent', () => {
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

    expect(respondSessionTabClose).toHaveBeenCalledWith({ requestId: 'req-clean-undone' })
    await new Promise<(string | null)[]>((resolve) => afterPendingTabs([TAB_ID], resolve))
    expect(useAppStore.getState().unifiedTabsByWorktree[WORKTREE_ID] ?? []).toEqual([])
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

    expect(respondSessionTabClose).toHaveBeenCalledWith({ requestId: 'req-force-draft' })
    await new Promise<(string | null)[]>((resolve) => afterPendingTabs([TAB_ID], resolve))
    expect(useAppStore.getState().unifiedTabsByWorktree[WORKTREE_ID] ?? []).toEqual([])
  })
})
