// A binding-only frame redraws every pane's binding as a build would, not only the panes it names.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { toRemoteRuntimePtyId } from '../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { toWebTerminalSurfaceTabId } from '../../../../../shared/workspace-layout/terminal-surface-id'
import type { PublishedTab } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { setFrameDrawnServerWorkspaces } from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import {
  indexMirroredTerminalSurfaces,
  resetMirroredTerminalHandlesForTests
} from '../../web-session-tabs-sync/terminal-handles/mirrored-terminal-handle-index'
import { mainLayoutFrameSender } from '../testing/main-loaded-layout-frames.test-fixture'
import {
  CAPABLE,
  createFakeLayoutStreams,
  createServerHarness,
  ENV,
  LEAF_ID,
  SECOND_LEAF_ID,
  senderSnapshot,
  serverLayout,
  serverTerminalTab,
  sessionTabs,
  settle,
  surface,
  WT
} from './testing/server-layout-frames.test-fixture'

type Mocks = {
  streams: ReturnType<typeof createFakeLayoutStreams> | null
  owners: Map<string, string>
}

const mocks = vi.hoisted((): Mocks => ({ streams: null, owners: new Map() }))

vi.mock('../frames/runtime-layout-client', () => ({
  subscribeRuntimeLayout: (
    ...args: Parameters<ReturnType<typeof createFakeLayoutStreams>['subscribe']>
  ) => mocks.streams!.subscribe(...args)
}))

vi.mock('../../web-session-tabs-sync/workspace-selection/mirrored-workspace-owner', () => ({
  mirroredRuntimeEnvironmentIdForWorkspace: (_state: unknown, key: string | null | undefined) =>
    key ? (mocks.owners.get(key) ?? null) : null
}))

vi.mock('../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspaces', () => ({
  resyncMirroredServerWorkspace: async () => {}
}))

const harness = createServerHarness(mocks)

beforeEach(() => {
  vi.stubGlobal('window', { api: {} })
  mocks.streams = createFakeLayoutStreams()
  mocks.owners.clear()
  setFrameDrawnServerWorkspaces(ENV, new Set())
  resetMirroredTerminalHandlesForTests()
})

afterEach(() => {
  harness.uninstallAll()
  setFrameDrawnServerWorkspaces(ENV, new Set())
  resetMirroredTerminalHandlesForTests()
  vi.unstubAllGlobals()
})

function sleptTab(hostTabId: string, leafId: string): PublishedTab {
  const tab = serverTerminalTab(hostTabId, leafId, 'server-pty-2')
  return { ...tab, terminal: { ...tab.terminal!, panes: [{ leafId, status: 'sleeping' }] } }
}

it('replaces a pane binding the window wrote ahead of the frames when another pane rebinds', async () => {
  const store = harness.mirroredStore()
  harness.setServers(store, [CAPABLE])
  harness.install(store)
  const stream = mocks.streams!.openTo(ENV)
  const sender = mainLayoutFrameSender()
  const first = serverTerminalTab('host-tab-1', LEAF_ID, 'server-pty-1')
  const bound = serverLayout([
    first,
    serverTerminalTab('host-tab-2', SECOND_LEAF_ID, 'server-pty-2')
  ])
  mocks.streams!.send(stream, senderSnapshot(sender, { [WT]: bound }, 1))
  indexMirroredTerminalSurfaces(
    ENV,
    sessionTabs(
      [
        surface('host-tab-1', LEAF_ID, 'handle-1'),
        surface('host-tab-2', SECOND_LEAF_ID, 'handle-2')
      ],
      2
    )
  )
  await settle()

  // The first tab's pane binds a terminal the frames do not name yet, as a wake that beats them does.
  const firstTabId = toWebTerminalSurfaceTabId('host-tab-1')
  const layout = store.getState().terminalLayoutsByTabId[firstTabId]!
  store.getState().setTabLayout(firstTabId, {
    ...layout,
    ptyIdsByLeafId: { [LEAF_ID]: toRemoteRuntimePtyId('woken-ahead', ENV) }
  })

  // A frame that changes only the second tab's binding.
  mocks.streams!.send(
    stream,
    sender.records(WT, serverLayout([first, sleptTab('host-tab-2', SECOND_LEAF_ID)]), 3)
  )
  await settle()

  // As a full build of the workspace draws it.
  expect(store.getState().terminalLayoutsByTabId[firstTabId]?.ptyIdsByLeafId).toEqual({
    [LEAF_ID]: toRemoteRuntimePtyId('handle-1', ENV)
  })
  expect(
    store.getState().terminalLayoutsByTabId[toWebTerminalSurfaceTabId('host-tab-2')]?.ptyIdsByLeafId
  ).toEqual({})
})
