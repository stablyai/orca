import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeTabGroup, makeUnifiedTab } from '@/store/slices/tabs/tab-group.test-fixture'
import { makeOpenFile } from '@/store/slices/editor/types/open-file.test-fixture'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import { createFakeServerMain } from './testing/server-layout-editor-handover.test-fixture'
import type { LayoutCommand } from '#shared/workspace-layout/workspace-layout-command-types'
import { ownedEditorFileId } from '#shared/workspace-session/workspace-session-pane-ownership'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import {
  setFrameDrawnServerWorkspaces,
  setPureClientServerEnvironment
} from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { serverLayoutApplyRoute } from './server-layout-apply-routes'
import { mainLayoutFrameSender } from '../testing/main-loaded-layout-frames.test-fixture'
import {
  CAPABLE,
  createFakeLayoutStreams,
  createServerHarness,
  ENV,
  senderSnapshot,
  serverLayout,
  settle,
  WT
} from './testing/server-layout-frames.test-fixture'

type HandoverMocks = {
  owners: Map<string, string>
  streams?: ReturnType<typeof createFakeLayoutStreams>
  server?: ReturnType<typeof createFakeServerMain>
}

const mocks = vi.hoisted((): HandoverMocks => ({ owners: new Map() }))

vi.mock('../frames/runtime-layout-client', () => ({
  subscribeRuntimeLayout: (
    ...args: Parameters<ReturnType<typeof createFakeLayoutStreams>['subscribe']>
  ) => mocks.streams!.subscribe(...args)
}))

vi.mock('../../web-session-tabs-sync/workspace-selection/mirrored-workspace-owner', () => ({
  mirroredRuntimeEnvironmentIdForWorkspace: (_state: unknown, key: string | null | undefined) =>
    key ? (mocks.owners.get(key) ?? null) : null
}))

vi.mock('../../rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (
    target: { environmentId: string },
    method: string,
    params: { command?: LayoutCommand }
  ) => {
    if (
      method === 'layout.apply' &&
      target.environmentId === ENV &&
      mocks.server &&
      params.command
    ) {
      return mocks.server.reply(params.command)
    }
    return { ok: true, result: {} }
  }
}))

describe('editor handover on host switch', () => {
  const harness = createServerHarness(mocks)

  beforeEach(() => {
    vi.stubGlobal('window', { api: {} })
    mocks.streams = createFakeLayoutStreams()
    mocks.owners.clear()
    setFrameDrawnServerWorkspaces(ENV, new Set())
    setPureClientServerEnvironment(ENV, null)
  })

  afterEach(() => {
    harness.uninstallAll()
    mocks.server = undefined
    for (const environmentId of [ENV, 'other']) {
      setFrameDrawnServerWorkspaces(environmentId, new Set())
      setPureClientServerEnvironment(environmentId, null)
    }
    vi.unstubAllGlobals()
  })

  async function switchBeforeOwnerSnapshot() {
    const store = createTestStore()
    const filePath = '/worktree/note.txt'
    const id = ownedEditorFileId(filePath, WT, ENV)
    const file = makeOpenFile({
      id,
      filePath,
      relativePath: 'note.txt',
      worktreeId: WT,
      runtimeEnvironmentId: ENV
    })
    const tab = makeUnifiedTab({
      id: 'note',
      entityId: id,
      contentType: 'editor',
      groupId: 'g',
      worktreeId: WT
    })
    store.setState({
      openFiles: [file],
      unifiedTabsByWorktree: { [WT]: [tab] },
      groupsByWorktree: { [WT]: [makeTabGroup({ id: 'g', worktreeId: WT, tabOrder: ['note'] })] }
    })
    mocks.owners.set(WT, ENV)
    harness.setServers(store, [CAPABLE, { ...CAPABLE, environmentId: 'other', runtimeId: 'other' }])
    const streams = mocks.streams!
    mocks.server = createFakeServerMain(streams, { [WT]: serverLayout([]) })
    harness.install(store)
    streams.send(
      streams.openTo('other'),
      senderSnapshot(mainLayoutFrameSender(), { [WT]: serverLayout([]) }, 1)
    )
    await settle()

    mocks.owners.set(WT, 'other')
    store.setState({
      activeWorktreeId: WT,
      activeWorkspaceExecutionHostId: toRuntimeExecutionHostId('other')
    })
    await settle()
    expect(store.getState().openFiles).toMatchObject([{ filePath: '/worktree/note.txt' }])
    return { store, streams, id, file, tab, server: mocks.server }
  }

  it('keeps a desktop editor on its original server when the user switches hosts before its snapshot', async () => {
    const { store, streams, server } = await switchBeforeOwnerSnapshot()
    server.connect(streams.openTo(ENV))
    await settle()
    expect(store.getState().openFiles).toEqual([])

    mocks.owners.set(WT, ENV)
    store.setState({ activeWorkspaceExecutionHostId: toRuntimeExecutionHostId(ENV) })
    await settle()
    expect(store.getState().openFiles).toMatchObject([
      { filePath: '/worktree/note.txt', runtimeEnvironmentId: ENV }
    ])
  })

  it('keeps the editor and draft off the other host when its owner refuses the stream', async () => {
    const { store, streams, id } = await switchBeforeOwnerSnapshot()
    store.getState().setEditorDraft(id, 'only on the original host')
    streams.openTo(ENV).onStatus({ state: 'refused' })
    await settle()
    expect(serverLayoutApplyRoute('other', WT)).toBeTruthy()
    expect(store.getState().unifiedTabsByWorktree[WT] ?? []).toEqual([])

    mocks.owners.set(WT, ENV)
    store.setState({ activeWorkspaceExecutionHostId: toRuntimeExecutionHostId(ENV) })
    await settle()
    expect(store.getState().unifiedTabsByWorktree[WT]).toMatchObject([
      { id: 'note', entityId: id, executionHostId: toRuntimeExecutionHostId(ENV) }
    ])
    expect(store.getState().editorDrafts[id]).toBe('only on the original host')
  })

  it('restores both editors when parked previews lose their split on a host switch', async () => {
    const { store, streams, file, tab } = await switchBeforeOwnerSnapshot()
    const filePath = '/worktree/next.txt'
    const id = ownedEditorFileId(filePath, WT, ENV)
    store.setState({
      openFiles: [file, { ...file, id, filePath, relativePath: 'next.txt' }],
      unifiedTabsByWorktree: { [WT]: [{ ...tab, isPreview: true }] }
    })
    store.getState().createUnifiedTab(WT, 'editor', {
      id: 'next',
      entityId: id,
      isPreview: true,
      split: { sourceGroupId: tab.groupId, splitDirection: 'right' }
    })
    streams.openTo(ENV).onStatus({ state: 'refused' })
    await settle()
    expect(store.getState().unifiedTabsByWorktree[WT] ?? []).toEqual([])

    mocks.owners.set(WT, ENV)
    store.setState({ activeWorkspaceExecutionHostId: toRuntimeExecutionHostId(ENV) })
    await settle()
    expect(store.getState().unifiedTabsByWorktree[WT]?.map((t) => t.id)).toEqual(['note', 'next'])
    expect(store.getState().openFiles.map((f) => f.id)).toEqual([file.id, id])
  })
})
