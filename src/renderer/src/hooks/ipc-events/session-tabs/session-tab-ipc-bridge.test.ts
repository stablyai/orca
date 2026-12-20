// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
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

function seedPinnedEditorTab(): void {
  const file: OpenFile = {
    id: FILE_ID,
    filePath: FILE_ID,
    relativePath: 'src/App.tsx',
    worktreeId: WORKTREE_ID,
    language: 'typescript',
    isDirty: false,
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
    isPinned: true,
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
    seedPinnedEditorTab()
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
})
