// @vitest-environment happy-dom
import { guardPinnedTabClose } from '@/store/slices/tabs/closing/pinned-tab-close-guard'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { afterEach, expect, it, vi } from 'vitest'
import type * as RuntimeRpcCallModule from '@/runtime/rpc/calls/runtime-rpc-call'
import { drawTabsFromMain } from '@/store/slices/tabs/tabs-drawn-from-main.test-fixture'
import type {
  SessionTabCloseRequest,
  SessionTabCloseResponse
} from '../../../../../shared/workspace-layout/client-views/session-tab-close'
import { useAppStore } from '@/store/index'
import { registerSessionTabIpcBridge } from './session-tab-ipc-bridge'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeRpcClientWithLayoutApply({
    ...(await importOriginal<typeof RuntimeRpcCallModule>()),
    callRuntimeRpc: vi.fn().mockResolvedValue({ ok: true })
  })
)
vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeLayoutClientWithTestFrames(await importOriginal())
)

const WT = 'wt-1'
const notes = {
  filePath: '/repo/notes.txt',
  relativePath: 'notes.txt',
  worktreeId: WT,
  language: 'plaintext',
  mode: 'edit' as const
}

afterEach(() => {
  vi.unstubAllGlobals()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('keeps the last view of unsaved text open unless the caller agreed to lose it', async () => {
  const listeners: ((request: SessionTabCloseRequest) => void)[] = []
  const responses: SessionTabCloseResponse[] = []
  vi.stubGlobal('api', {
    ...window.api,
    ui: {
      onCloseSessionTab: () => () => {},
      onSessionTabCloseRequest: (listener: (request: SessionTabCloseRequest) => void) => {
        listeners.push(listener)
        return () => {}
      },
      onMoveSessionTab: () => () => {},
      respondSessionTabClose: (response: SessionTabCloseResponse) => responses.push(response)
    }
  })
  registerSessionTabIpcBridge([])
  const drawn = await drawTabsFromMain(useAppStore)
  const close = async (
    tabId: string,
    editorClose?: SessionTabCloseRequest['editorClose']
  ): Promise<string | undefined> => {
    listeners[0]?.({ requestId: tabId, tabId, worktreeId: WT, editorClose })
    await drawn.settle()
    return responses.pop()?.error
  }
  const tabIds = (): string[] =>
    (useAppStore.getState().unifiedTabsByWorktree[WT] ?? []).map((tab) => tab.id)

  void useAppStore.getState().openFile(notes)
  await drawn.settle()
  const groupId = useAppStore.getState().groupsByWorktree[WT]?.[0]?.id ?? ''
  const targetGroupId = useAppStore.getState().createEmptySplitGroup(WT, groupId, 'right') ?? ''
  await drawn.settle()
  void useAppStore.getState().openFile(notes, { targetGroupId })
  await drawn.settle()
  const [first = '', second = ''] = tabIds()
  const fileId = useAppStore.getState().openFiles[0]?.id ?? ''
  useAppStore.setState({
    settings: { ...getDefaultSettings('/home/u'), confirmClosePinnedTab: false }
  })
  useAppStore.getState().pinTab(second)
  await drawn.settle()
  expect(await close(second)).toBe('session_tab_close_pinned')
  const desktopClose = new Promise<string | undefined>((resolve) => {
    guardPinnedTabClose({
      isPinned: true,
      tabLabel: notes.relativePath,
      onClose: (pinConfirmed) => resolve(close(second, { pinConfirmed }))
    })
  })
  expect(await desktopClose).toBeUndefined()
  expect(tabIds()).toEqual([first])

  useAppStore.getState().setEditorDraft(fileId, 'typed, not saved')
  useAppStore.getState().markFileDirty(fileId, true)
  await drawn.settle()

  expect(await close(first)).toBe('editor_tab_has_unsaved_draft')
  expect(tabIds()).toEqual([first])
  expect(useAppStore.getState().editorDrafts[fileId]).toBe('typed, not saved')

  useAppStore.getState().pinTab(first)
  await drawn.settle()
  expect(await close(first, { pinConfirmed: true })).toBe('editor_tab_has_unsaved_draft')
  expect(useAppStore.getState().editorDrafts[fileId]).toBe('typed, not saved')
  expect(await close(first, { discardUnsavedDraft: true })).toBe('session_tab_close_pinned')
  expect(tabIds()).toEqual([first])
  expect(await close(first, { pinConfirmed: true, discardUnsavedDraft: true })).toBeUndefined()
  expect(tabIds()).toEqual([])
  drawn.close()
})
