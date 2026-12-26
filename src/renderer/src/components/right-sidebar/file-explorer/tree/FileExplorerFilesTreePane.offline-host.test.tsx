// @vitest-environment happy-dom
import type { ComponentProps } from 'react'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import type { RelayedWslHostView } from '../../../../../../shared/remote-runtime/relay/relayed-wsl-host-view'
import { setRelayedWslHosts } from '../../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import { toRuntimeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { wslBridgeOfflineMessage } from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import { describeFileExplorerReadError } from '../panel/file-explorer-read-error'
import { FileExplorerFilesTreePane } from './FileExplorerFilesTreePane'
import { createFileExplorerRowProjection } from './file-explorer-row-projection'
import type { DirCache, TreeNode } from '@/lib/files/explorer/file-explorer-types'

const ROOT = '/home/u/app'
const RAW = /raw refusal/
const OFFLINE = /ubuntu on Desk PC is offline/
const SRC: TreeNode = {
  name: 'src',
  path: `${ROOT}/src`,
  relativePath: 'src',
  isDirectory: true,
  depth: 0
}

function renderPane(rows: TreeNode[], shownDirCache: Record<string, DirCache>): void {
  const none = new Set<string>()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fields the pane reads to paint; its actions are never called.
  const props = {
    activeRepo: null,
    worktreePath: ROOT,
    displayRootPath: ROOT,
    explorerView: 'files',
    activeFileId: null,
    tree: { shownDirCache, loadingDirPaths: none, rootError: null, sourceWorkspaceId: null },
    selection: { selectedPaths: none },
    paneState: {
      scrollRef: { current: null },
      fileDropOwnerRef: { current: null },
      statusByRelativePath: new Map(),
      folderStatusByRelativePath: new Map(),
      deletion: { deleteShortcutLabel: '' },
      dragDrop: { rootDragHandlers: {} },
      inlineInputState: { inlineInput: null },
      inlineInputIndex: -1,
      rowScrolling: {
        flashingPath: null,
        virtualizer: {
          getTotalSize: () => rows.length * 20,
          getVirtualItems: () =>
            rows.map((row, index) => ({ key: row.path, index, size: 20, start: index * 20 }))
        }
      },
      handlers: {},
      nodeCommands: {}
    },
    rowProjection: createFileExplorerRowProjection(rows),
    ignoredByRelativePath: none,
    rowExpandedPaths: new Set(rows.map((row) => row.path)),
    visibleRowCount: rows.length
  } as unknown as ComponentProps<typeof FileExplorerFilesTreePane>
  render(
    <TooltipProvider>
      <FileExplorerFilesTreePane {...props} />
    </TooltipProvider>
  )
}

afterEach(() => {
  cleanup()
  setRelayedWslHosts([])
  useAppStore.setState(useAppStore.getInitialState())
})

it.each([
  { place: 'the panel', rows: [], cache: { [ROOT]: { children: [], error: 'raw refusal' } } },
  {
    place: 'an expanded folder row',
    rows: [SRC],
    cache: { [ROOT]: { children: [SRC] }, [SRC.path]: { children: [], error: 'raw refusal' } }
  }
])('names a removed host on $place instead of its raw read error', ({ rows, cache }) => {
  const host: RelayedWslHostView = {
    environmentId: 'relayed-wsl:win:wsl%3Aubuntu',
    pairedEnvironmentId: 'win',
    pairedName: 'Desk PC',
    label: 'Ubuntu',
    distro: 'Ubuntu',
    relay: 'ready'
  }
  useAppStore.setState({
    activeWorktreeId: `repo-1::${ROOT}`,
    runtimeEnvironments: [
      {
        id: 'win',
        name: 'Desk PC',
        createdAt: 1,
        updatedAt: 1,
        lastUsedAt: null,
        runtimeId: null,
        endpoints: [],
        preferredEndpointId: ''
      }
    ],
    repos: [
      {
        id: 'repo-1',
        path: ROOT,
        displayName: 'app',
        badgeColor: '',
        addedAt: 1,
        executionHostId: toRuntimeExecutionHostId(host.environmentId)
      }
    ]
  })
  setRelayedWslHosts([host])
  renderPane(rows, cache)
  expect(screen.queryByText(RAW)).not.toBeNull()

  act(() => setRelayedWslHosts([], ['win']))
  expect(screen.queryByText(OFFLINE)).not.toBeNull()
  expect(screen.queryByText(RAW)).toBeNull()

  act(() => setRelayedWslHosts([host]))
  expect(screen.queryByText(RAW)).not.toBeNull()
})

it.each([
  { place: 'an empty list', rows: [] },
  { place: 'files listed before', rows: [SRC] }
])('offers no Retry beside $place while the project is offline', ({ rows }) => {
  useAppStore.setState({ wslBridgeOffline: true })
  const error = describeFileExplorerReadError(
    new Error(
      `Error invoking remote method 'fs:readDir': WslBridgeOfflineError: ${wslBridgeOfflineMessage('qarun')}`
    )
  )
  renderPane(rows, { [ROOT]: { children: rows, error } })
  expect(screen.queryByText(/Projects in qarun opened from Windows are offline/)).not.toBeNull()
  expect(screen.queryByText(/WSL_BRIDGE_OFFLINE/)).toBeNull()
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()

  act(() => useAppStore.setState({ wslBridgeOffline: false }))
  expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeNull()
})
