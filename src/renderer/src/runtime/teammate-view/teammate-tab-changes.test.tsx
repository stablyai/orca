// @vitest-environment happy-dom

import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { personWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'
import { useTeammateTabChanges } from './teammate-tab-changes'
import {
  teammateViewHostId,
  teammateViewOwner
} from '../../../../shared/workspace/identity/teammate-view-owner-name'
import { RUNTIME_PROTOCOL_VERSION } from '../../../../shared/remote-runtime/protocol/protocol-version'
import { ensureRuntimeEnvironmentCompatible } from '../rpc/compatibility/runtime-compatibility-probe'
import { clearRuntimeCompatibilityCache } from '../rpc/compatibility/runtime-compatibility-cache'
import { useWebSessionTabsSync } from '../web-session-tabs-sync/use-web-session-tabs-sync'
import { resetWebSessionTabsSyncTestState } from '../web-session-tabs-sync/testing/web-session-tabs-sync.test-fixture'
import { useTeammateViewLifetime } from './teammate-view-lifetime'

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

// As main's view answers status.get.
const VIEW_STATUS = {
  runtimeId: 'runtime-host',
  rendererGraphEpoch: 1,
  graphStatus: 'ready',
  authoritativeWindowId: null,
  liveTabCount: 0,
  liveLeafCount: 0,
  protocolVersion: RUNTIME_PROTOCOL_VERSION,
  deviceScope: 'runtime'
}

afterEach(() => {
  clearRuntimeCompatibilityCache()
  vi.unstubAllGlobals()
})

it('keeps a teammate’s new-tab baseline current while their workspace shows, panel open or not', async () => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  // Their workspace's row comes from its Home's.
  useAppStore.setState({
    workspaceSessionReady: true,
    folderWorkspaces: [
      makeFolderWorkspace({
        id: 'home-1',
        name: 'Helper',
        folderPath: '/home/bot-1',
        executionHostId: LOCAL_EXECUTION_HOST_ID
      })
    ]
  })
  useAppStore.getState().setActiveWorktree(HOME, LOCAL_EXECUTION_HOST_ID)
  useAppStore.getState().createTab(HOME)

  resetWebSessionTabsSyncTestState()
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
    },
    // The view's own paired stream draws their workspace while it shows.
    runtimeEnvironments: {
      ...window.api?.runtimeEnvironments,
      call: vi.fn(async ({ method }: { method: string }) => ({
        id: 'r',
        ok: true,
        result: method === 'status.get' ? VIEW_STATUS : {},
        _meta: { runtimeId: 'runtime-host' }
      })),
      getStatus: vi.fn(async () => ({ ok: true, result: VIEW_STATUS })),
      subscribe: vi.fn(
        async (
          args: { method: string },
          callbacks: { onResponse: (response: unknown) => void }
        ) => {
          if (args.method === 'session.tabs.subscribe') {
            streams.push(callbacks.onResponse)
          }
          return { unsubscribe: vi.fn(), sendBinary: vi.fn() }
        }
      )
    }
  })
  const send = (stream: number, tabIds: string[], changedAt?: number) =>
    act(() =>
      streams[stream]?.({
        ok: true,
        _meta: { runtimeId: 'host-runtime' },
        result: {
          type: 'updated',
          ...frame,
          ...(stream === 1 ? { worktree: VIEW } : {}),
          tabs: frame.tabs.filter((tab) => tabIds.includes(tab.id)),
          ...(changedAt === undefined ? {} : { tabListChangedAt: changedAt })
        }
      })
    )

  const panel = renderHook(() => useTeammateTabChanges([VIEW], { kind: 'local' }))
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
  const shown = renderHook(() => {
    useWebSessionTabsSync()
    useTeammateViewLifetime()
  })
  // As entering does: the view's status first, then their workspace on its host.
  await ensureRuntimeEnvironmentCompatible(teammateViewOwner(VIEW))
  act(() =>
    useAppStore
      .getState()
      .setActiveWorktree(VIEW, teammateViewHostId(VIEW), { skipActivationSpawn: true })
  )
  await vi.waitFor(() => expect(streams).toHaveLength(2))
  send(1, ['tab-1::leaf-1', 'doc-1', 'page-1'], 7)
  act(() =>
    useAppStore
      .getState()
      .setActiveWorktree(HOME, LOCAL_EXECUTION_HOST_ID, { skipActivationSpawn: true })
  )
  shown.unmount()

  const again = renderHook(() => useTeammateTabChanges([VIEW], { kind: 'local' }))
  await vi.waitFor(() => expect(streams).toHaveLength(3))
  send(2, ['tab-1::leaf-1', 'doc-1', 'page-1'], 7)
  expect(again.result.current.fresh.has(VIEW)).toBe(false)
  again.unmount()
})
