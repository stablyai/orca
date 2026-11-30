// @vitest-environment happy-dom

import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { personWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'
import { useTeammateTabChanges } from './teammate-tab-changes'
import { useTeammateViewMirror } from './teammate-view-mirror'

const HOME = 'folder:home-1'
const VIEW = personWorkspaceKey({
  folderWorkspaceId: 'home-1',
  botId: 'bot-1',
  accountId: 'acct-p'
})
const PTY = `${VIEW}@@serve-1`

const frame = {
  worktree: HOME,
  publicationEpoch: 'renderer:epoch-1',
  snapshotVersion: 3,
  activeGroupId: 'g-1',
  activeTabId: 'tab-1::leaf-1',
  activeTabType: 'terminal',
  tabGroups: [{ id: 'g-1', activeTabId: 'tab-1', tabOrder: ['tab-1', 'doc-1', 'page-1'] }],
  tabs: [
    {
      type: 'terminal',
      id: 'tab-1::leaf-1',
      parentTabId: 'tab-1',
      leafId: 'leaf-1',
      title: 'Terminal 1',
      customTitle: null,
      ptyId: PTY,
      parentLayout: {
        root: { type: 'leaf', leafId: 'leaf-1' },
        activeLeafId: 'leaf-1',
        expandedLeafId: null,
        ptyIdsByLeafId: { 'leaf-1': PTY }
      },
      isActive: true,
      status: 'ready',
      terminal: 'term_handle-1'
    },
    {
      type: 'markdown',
      id: 'doc-1',
      title: 'notes.md',
      filePath: '/home/notes.md',
      relativePath: 'notes.md',
      language: 'markdown',
      mode: 'edit',
      isDirty: false,
      isActive: false,
      sourceFileId: 'doc-1',
      sourceFilePath: '/home/notes.md',
      sourceRelativePath: 'notes.md',
      documentVersion: 'v1'
    },
    {
      type: 'browser',
      id: 'page-1',
      title: 'Browser',
      browserWorkspaceId: 'page-1',
      browserPageId: 'page-1',
      browserProfileId: 'default',
      placement: {
        kind: 'client',
        browserHostClientId: 'client-1',
        browserHostGeneration: 1,
        pageHostGeneration: 1
      },
      url: 'https://example.com/',
      faviconUrl: null,
      loading: false,
      canGoBack: false,
      canGoForward: false,
      isActive: false,
      clientHost: { deviceName: 'Laptop', offline: false }
    }
  ]
}

afterEach(() => {
  vi.unstubAllGlobals()
})

it('keeps a teammate’s new-tab baseline current while their workspace shows, panel open or not', async () => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.getState().setActiveWorktree(HOME, LOCAL_EXECUTION_HOST_ID)
  useAppStore.getState().createTab(HOME)

  const streams: ((response: unknown) => void)[] = []
  vi.stubGlobal('api', {
    ...window.api,
    runtime: {
      ...window.api?.runtime,
      call: vi.fn(async () => ({ ok: true, result: {} })),
      subscribe: vi.fn(async (_request: unknown, onResponse: (response: unknown) => void) => {
        streams.push(onResponse)
        return { unsubscribe: vi.fn() }
      })
    }
  })
  const send = (stream: number, tabIds: string[], changedAt?: number) =>
    act(() =>
      streams[stream]?.({
        ok: true,
        result: {
          type: 'updated',
          ...frame,
          tabs: frame.tabs.filter((tab) => tabIds.includes(tab.id)),
          ...(changedAt === undefined ? {} : { tabListChangedAt: changedAt })
        }
      })
    )

  const panel = renderHook(() => useTeammateTabChanges([VIEW]))
  await vi.waitFor(() => expect(streams).toHaveLength(1))
  send(0, ['doc-1'], 5)
  expect(panel.result.current.changedAt.get(VIEW)).toBe(5)
  expect(panel.result.current.fresh.has(VIEW)).toBe(false)
  send(0, ['doc-1', 'page-1'], 6)
  expect(panel.result.current.fresh.has(VIEW)).toBe(true)
  // An older host sends no time: the panel falls back on its own.
  send(0, ['doc-1', 'page-1'])
  expect(panel.result.current.changedAt.has(VIEW)).toBe(false)
  panel.unmount()

  // Viewed with the panel closed: they open a terminal the owner sees there.
  const mirror = renderHook(() => useTeammateViewMirror())
  act(() => useAppStore.getState().setActiveWorktree(VIEW, LOCAL_EXECUTION_HOST_ID))
  await vi.waitFor(() => expect(streams).toHaveLength(2))
  send(1, ['tab-1::leaf-1', 'doc-1', 'page-1'], 7)
  act(() =>
    useAppStore
      .getState()
      .setActiveWorktree(HOME, LOCAL_EXECUTION_HOST_ID, { skipActivationSpawn: true })
  )
  mirror.unmount()

  const again = renderHook(() => useTeammateTabChanges([VIEW]))
  await vi.waitFor(() => expect(streams).toHaveLength(3))
  send(2, ['tab-1::leaf-1', 'doc-1', 'page-1'], 7)
  expect(again.result.current.fresh.has(VIEW)).toBe(false)
  again.unmount()
})
