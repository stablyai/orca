import { afterEach, expect, it, vi } from 'vitest'
import { createWebRuntimeSessionBrowserTabOnHost } from '@/runtime/browser/creation/web-runtime-browser-creation'
import { resetWebSessionTabsSnapshotFreshnessForTests } from '@/runtime/web-session-tabs-sync/tracking/tracking-lifecycle'
import { useAppStore } from '@/store/index'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import {
  BROWSER_SCREENCAST_RUNTIME_CAPABILITY,
  BROWSER_TAB_CREATE_KNOWN_ID_RUNTIME_CAPABILITY
} from '#shared/browser/runtime/browser-runtime-capabilities'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { RuntimeMobileSessionTabsResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { LayoutCommand } from '#shared/workspace-layout/workspace-layout-command-types'
import type { PublishedWorkspaceLayout } from '#shared/workspace-layout/published-layout/workspace-layout-published'
import { ownedEditorFileId } from '#shared/workspace-session/workspace-session-pane-ownership'
import { installServerLayoutFrames } from './server-layout-frames'
import { createFakeServerMain } from './testing/server-layout-editor-handover.test-fixture'
import {
  createFakeLayoutStreams,
  runtimeEnvironment,
  runtimeStatusEntry,
  settle
} from './testing/server-layout-frames.test-fixture'

const WS = 'there::/srv'
const SERVER = 'server'
const HOST = `runtime:${SERVER}` as const
const GROUP = 'desktop-group'
const fakes = vi.hoisted(
  (): {
    streams?: ReturnType<typeof createFakeLayoutStreams>
    apply?: (command: LayoutCommand) => Promise<unknown>
  } => ({})
)
vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', () => ({
  subscribeRuntimeLayout: (
    ...args: Parameters<ReturnType<typeof createFakeLayoutStreams>['subscribe']>
  ) => fakes.streams!.subscribe(...args)
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (original) => ({
  ...(await original<object>()),
  callRuntimeRpc: async (
    target: { kind: string },
    method: string,
    params: { command: LayoutCommand }
  ) =>
    target.kind === 'environment' && method === 'layout.apply'
      ? fakes.apply!(params.command)
      : { ok: true, result: {} }
}))

let stop = (): void => {}
afterEach(() => {
  stop()
  resetWebSessionTabsSnapshotFreshnessForTests()
  const { remoteBrowserPageHandlesByPageId, removeRemoteBrowserPageHandle } = useAppStore.getState()
  Object.keys(remoteBrowserPageHandlesByPageId).forEach((id) => removeRemoteBrowserPageHandle(id))
  const { remoteBrowserPageHandlesByPageId: noHandles } = useAppStore.getState()
  useAppStore.setState(
    { ...useAppStore.getInitialState(), remoteBrowserPageHandlesByPageId: noHandles },
    true
  )
  vi.unstubAllGlobals()
})

type ServerCall = { method: string; params: { page: string; targetGroupId?: string } }

/** A paired server that has no layout of the workspace; `beforeCreateAnswers` runs once its frame is drawn. */
async function pairedServer(beforeCreateAnswers: () => void = () => {}) {
  const streams = createFakeLayoutStreams()
  const layouts: Record<string, PublishedWorkspaceLayout> = {}
  const server = createFakeServerMain(streams, layouts)
  Object.assign(fakes, { streams, apply: server.reply })
  const calls: string[] = []
  const pages: string[] = []
  const sessionTabs = (): RuntimeMobileSessionTabsResult => ({
    worktree: WS,
    publicationEpoch: 'epoch',
    snapshotVersion: calls.length,
    activeGroupId: GROUP,
    activeTabId: pages[0] ?? null,
    activeTabType: 'browser',
    tabs: pages.map((page) => ({
      type: 'browser',
      id: page,
      title: 'Browser',
      browserWorkspaceId: page,
      browserPageId: page,
      url: 'about:blank',
      loading: false,
      canGoBack: false,
      canGoForward: false,
      isActive: true
    }))
  })
  const answer = async ({ method, params }: ServerCall): Promise<unknown> => {
    calls.push(method)
    if (method === 'browser.tabCreate') {
      pages.push(params.page)
      const opened = await server.reply({
        type: 'openBrowserTab',
        workspace: WS,
        pageId: params.page,
        ...(params.targetGroupId ? { groupId: params.targetGroupId } : {})
      })
      await settle()
      beforeCreateAnswers()
      return { browserPageId: params.page, frameSeq: opened.ok ? opened.frameSeq : undefined }
    }
    if (method === 'browser.tabClose') {
      pages.splice(pages.indexOf(params.page), 1)
      const closed = await server.reply({ type: 'closeTabs', workspace: WS, tabIds: [params.page] })
      return { closed: closed.ok, frameSeq: closed.ok ? closed.frameSeq : undefined }
    }
    return sessionTabs()
  }
  vi.stubGlobal('window', {
    api: {
      session: {},
      runtimeEnvironments: {
        prepareBrowserClientHostPlacement: async () => ({ kind: 'server' }),
        call: async (call: ServerCall) => ({
          id: '1',
          ok: true,
          result: await answer(call),
          _meta: { runtimeId: 'r1' }
        })
      }
    },
    location: { protocol: 'file:' },
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => true
  })
  const entry = runtimeStatusEntry('r1', true)
  entry.status?.capabilities?.push(
    BROWSER_SCREENCAST_RUNTIME_CAPABILITY,
    BROWSER_TAB_CREATE_KNOWN_ID_RUNTIME_CAPABILITY
  )
  useAppStore.setState({
    hydrationSucceeded: true,
    workspaceSessionReady: true,
    repos: [
      {
        id: 'there',
        path: '/srv',
        displayName: 'there',
        badgeColor: 'blue',
        addedAt: 0,
        executionHostId: HOST
      }
    ],
    worktreesByRepo: {
      there: [makeWorktree({ id: WS, repoId: 'there', path: '/srv', hostId: HOST })]
    },
    runtimeEnvironments: [runtimeEnvironment(SERVER, 'r1', 1)],
    runtimeEnvironmentCatalogHydrated: true,
    runtimeStatusByEnvironmentId: new Map([[SERVER, entry]]),
    activeWorktreeId: WS,
    activeWorkspaceExecutionHostId: HOST,
    groupsByWorktree: { [WS]: [{ id: GROUP, worktreeId: WS, activeTabId: null, tabOrder: [] }] },
    layoutByWorktree: { [WS]: { type: 'leaf', groupId: GROUP } },
    activeGroupIdByWorktree: { [WS]: GROUP }
  })
  stop = installServerLayoutFrames(useAppStore)
  server.connect(streams.openTo(SERVER))
  await settle()
  return { server, calls, pages }
}

const openFirstTab = () =>
  createWebRuntimeSessionBrowserTabOnHost(
    { worktreeId: WS, url: 'about:blank', targetGroupId: GROUP, clientTargetGroupId: GROUP },
    SERVER
  )

const drawnBrowserTabs = () => {
  const state = useAppStore.getState()
  return (state.browserTabsByWorktree[WS] ?? []).map((tab) => tab.id)
}

it('keeps the first browser tab of a workspace the server had no layout of', async () => {
  const { calls, pages } = await pairedServer()
  await expect(openFirstTab()).resolves.toBe(true)
  await settle()
  expect(calls).not.toContain('browser.tabClose')
  expect(drawnBrowserTabs()).toEqual(pages)
  expect(useAppStore.getState().groupsByWorktree[WS]).toMatchObject([
    { activeTabId: pages[0], tabOrder: pages }
  ])
  expect(useAppStore.getState().remoteBrowserPageHandlesByPageId[pages[0]!]?.staged).not.toBe(true)
})

it('keeps that tab closed when the user closes it before the create answers', async () => {
  const { calls, pages } = await pairedServer(() =>
    drawnBrowserTabs().forEach((id) => useAppStore.getState().closeBrowserTab(id))
  )
  await expect(openFirstTab()).resolves.toBe(false)
  await settle()
  expect(calls).toContain('browser.tabClose')
  expect(pages).toEqual([])
  expect(drawnBrowserTabs()).toEqual([])
})

const desktopFile: OpenFile = {
  id: ownedEditorFileId('/srv/a.txt', WS, SERVER),
  filePath: '/srv/a.txt',
  relativePath: 'a.txt',
  worktreeId: WS,
  language: 'plaintext',
  mode: 'edit',
  isDirty: false,
  runtimeEnvironmentId: SERVER
}

it.each([
  ['refused before', true, false],
  ['refused after', false, false],
  ['taken after', false, true]
])('keeps that tab when an editor only here is %s the create answers', async (_, early, taken) => {
  const { server, calls, pages } = await pairedServer()
  fakes.apply = async (command) => {
    if (!early) {
      await settle()
      await settle()
    }
    return taken ? server.reply(command) : { ok: false, code: 'tab_exists' }
  }
  const state = useAppStore.getState()
  useAppStore.setState({ openFiles: [desktopFile] })
  state.createUnifiedTab(WS, 'editor', {
    entityId: desktopFile.id,
    label: 'a.txt',
    targetGroupId: GROUP,
    executionHostId: HOST
  })
  await expect(openFirstTab()).resolves.toBe(true)
  await settle()
  await settle()
  expect(calls).not.toContain('browser.tabClose')
  expect(drawnBrowserTabs()).toEqual(pages)
  expect(useAppStore.getState().unifiedTabsByWorktree[WS]).toHaveLength(2)
})
