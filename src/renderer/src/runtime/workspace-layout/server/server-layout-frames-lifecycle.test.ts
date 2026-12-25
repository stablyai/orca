import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ownedEditorFileId } from '../../../../../shared/workspace-session/workspace-session-pane-ownership'

import type { PublishedTab } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import {
  pureClientDraftTabKey,
  type PureClientDesktopOverlayPatch
} from '../../../../../shared/workspace-session/pure-client-desktop-overlay'
import {
  setFrameDrawnServerWorkspaces,
  setPureClientServerEnvironment
} from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { resetMirroredTerminalTabsForTests } from '../../web-session-tabs-sync/terminal-handles/mirrored-terminal-tab-index'
import { mainLayoutFrameSender } from '../testing/main-loaded-layout-frames.test-fixture'
import {
  CAPABLE,
  createFakeLayoutStreams,
  createServerHarness,
  ENV,
  LEAF_ID,
  NOW,
  senderSnapshot,
  serverLayout,
  serverTerminalTab,
  settle,
  WT
} from './testing/server-layout-frames.test-fixture'

type LifecycleMocks = {
  streams: ReturnType<typeof createFakeLayoutStreams> | null
  owners: Map<string, string>
  rpcCalls: { method: string; params: unknown }[]
  resyncCalls: { environmentId: string; worktreeId: string }[]
}

const mocks = vi.hoisted((): LifecycleMocks => ({
  streams: null,
  owners: new Map(),
  rpcCalls: [],
  resyncCalls: []
}))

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
  resyncMirroredServerWorkspace: async (environmentId: string, worktreeId: string) => {
    mocks.resyncCalls.push({ environmentId, worktreeId })
  }
}))

vi.mock('../../rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (_target: unknown, method: string, params: unknown) => {
    mocks.rpcCalls.push({ method, params })
    return { ok: true }
  }
}))

describe('paired server layout frames lifecycle', () => {
  const harness = createServerHarness(mocks)

  beforeEach(() => {
    vi.stubGlobal('window', { api: {} })
    mocks.streams = createFakeLayoutStreams()
    mocks.owners.clear()
    mocks.rpcCalls.length = 0
    mocks.resyncCalls.length = 0
    setFrameDrawnServerWorkspaces(ENV, new Set())
    setPureClientServerEnvironment(ENV, null)
    resetMirroredTerminalTabsForTests()
  })

  afterEach(() => {
    harness.uninstallAll()
    setFrameDrawnServerWorkspaces(ENV, new Set())
    setPureClientServerEnvironment(ENV, null)
    resetMirroredTerminalTabsForTests()
    vi.unstubAllGlobals()
  })

  it("tells main at once when a frame takes a file's tab away, and not when it only names a tab", async () => {
    const patches: PureClientDesktopOverlayPatch[] = []
    vi.stubGlobal('window', {
      api: {
        session: {
          savePureClientDesktopOverlay: async (_id: string, patch: PureClientDesktopOverlayPatch) =>
            void patches.push(patch)
        }
      }
    })
    const store = harness.mirroredStore()
    harness.setServers(store, [{ ...CAPABLE, remoteClient: true }])
    harness.install(store)
    const stream = mocks.streams!.openTo(ENV)
    const sender = mainLayoutFrameSender()
    const terminalTab = serverTerminalTab('host-tab-1', LEAF_ID, 'server-pty-1')
    const file = {
      filePath: '/srv/a.txt',
      relativePath: 'a.txt',
      worktreeId: WT,
      language: 'plaintext'
    }
    const fileTab: PublishedTab = {
      id: 'host-file-1',
      kind: 'editor',
      entityId: file.filePath,
      executionHostId: 'local',
      createdAt: NOW,
      customTitle: null,
      color: null
    }
    const withFile = { ...serverLayout([terminalTab, fileTab]), editorFiles: [file] }
    const arriving = {
      ...withFile,
      editorDrafts: {
        [ownedEditorFileId(file.filePath, '', ENV)]: { dirtyDraftContent: 'arrived' }
      }
    }
    mocks.streams!.send(stream, senderSnapshot(sender, { [WT]: arriving }, 1))
    await settle()
    const [opened] = store.getState().openFiles
    expect(store.getState().editorDrafts[opened!.id]).toBe('arrived')
    // Main has no text for the file any more: what arrived stays.
    mocks.streams!.send(stream, senderSnapshot(sender, { [WT]: withFile }, 2))
    await settle()
    expect(store.getState().editorDrafts[opened!.id]).toBe('arrived')
    await vi.waitFor(() => expect(patches.some((patch) => patch.draftsSet)).toBe(true))
    patches.length = 0

    store.getState().setEditorDraft(opened!.id, 'typed on')
    const renamed = serverLayout([{ ...terminalTab, customTitle: 'Renamed' }, fileTab])
    mocks.streams!.send(
      stream,
      senderSnapshot(sender, { [WT]: { ...renamed, editorFiles: [file] } }, 3)
    )
    await settle()
    expect(patches.filter((patch) => patch.draftsSet)).toEqual([])

    mocks.streams!.send(stream, senderSnapshot(sender, { [WT]: serverLayout([terminalTab]) }, 4))
    await settle()
    expect(store.getState().openFiles).toEqual([])
    const removal = patches.find((patch) => patch.draftsRemove)
    expect(removal?.draftsRemove).toEqual([pureClientDraftTabKey(WT, file.filePath)])
    expect(removal).not.toHaveProperty('draftsEnded')
  })
})
