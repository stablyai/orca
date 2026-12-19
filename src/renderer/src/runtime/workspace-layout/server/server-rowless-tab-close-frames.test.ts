// #68892 through the real server frame sync: a server's tab session.tabs lists no row for closes on
// its layout, and a row tab closed beside it still reaches session.tabs.close.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  PublishedTab,
  PublishedWorkspaceLayout
} from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { EditorTabView } from '../../../../../shared/editor/views/editor-tab-view-types'
import type { LayoutCommand } from '../../../../../shared/workspace-layout/workspace-layout-command-types'
import { setFrameDrawnServerWorkspaces } from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { resetMirroredTerminalHandlesForTests } from '../../web-session-tabs-sync/terminal-handles/mirrored-terminal-handle-index'
import {
  CAPABLE,
  createFakeLayoutStreams,
  createServerHarness,
  ENV,
  LEAF_ID,
  serverLayout,
  serverTerminalTab,
  settle,
  WT
} from './testing/server-layout-frames.test-fixture'
import { createFakeServerMain } from './testing/server-layout-editor-handover.test-fixture'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import type { AppState } from '@/store/types'

type Mocks = {
  streams: ReturnType<typeof createFakeLayoutStreams> | null
  owners: Map<string, string>
  server: ReturnType<typeof createFakeServerMain> | null
  sessionCloses: string[]
  localApplies: unknown[]
}

const mocks = vi.hoisted((): Mocks => ({
  streams: null,
  owners: new Map(),
  server: null,
  sessionCloses: [],
  localApplies: []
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
  resyncMirroredServerWorkspace: async () => {}
}))

// The server's main answers layout.apply sent to it; this desktop's own main holds no server tab.
vi.mock('../../rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (
    target: { kind: string },
    method: string,
    params: { command: LayoutCommand }
  ) => {
    if (method !== 'layout.apply') {
      return { ok: true }
    }
    if (target.kind === 'environment') {
      return mocks.server!.reply(params.command)
    }
    mocks.localApplies.push(params.command)
    return { ok: false, code: 'workspace_not_found' }
  }
}))

// session.tabs.close as the server's main answers it: a row tab closes on its layout; a tab with
// no row is tab_not_found.
vi.mock('@/runtime/web-session-tabs-sync/actions/web-runtime-session-tab-lifecycle', () => ({
  closeWebRuntimeSessionTab: async (args: { worktreeId: string; tabId: string }) => {
    mocks.sessionCloses.push(args.tabId)
    const tab = mocks.server!.layout(args.worktreeId)?.tabs.find((t) => t.id === args.tabId)
    const view = tab?.editorView?.view
    if (!tab || (view?.mode === 'diff' && view.diffSource?.startsWith('combined-'))) {
      return 'unknown-tab'
    }
    return mocks.server!.closeTab(args.worktreeId, args.tabId)
  }
}))

const COMMIT = `${WT}::all-diffs::commit::0123abcd::owner::${encodeURIComponent(ENV)}`
const GRAPH = `${WT}::git-graph`
const UNSTAGED = `editor-diff:${encodeURIComponent(WT)}:${encodeURIComponent(ENV)}:unstaged:a.ts`

function diffTab(
  id: string,
  view: EditorTabView,
  kind: PublishedTab['kind'] = 'diff'
): PublishedTab {
  return {
    id,
    kind,
    entityId: id,
    executionHostId: 'local',
    createdAt: 1,
    customTitle: null,
    color: null,
    editorView: {
      view,
      file: { filePath: '/worktree/a.ts', relativePath: 'a.ts', language: 'typescript' }
    }
  }
}

function layout(): PublishedWorkspaceLayout {
  return serverLayout([
    serverTerminalTab('host-tab-1', LEAF_ID, 'server-pty-1'),
    diffTab(COMMIT, { mode: 'diff', diffSource: 'combined-commit' }),
    diffTab(UNSTAGED, { mode: 'diff', diffSource: 'unstaged' }),
    diffTab(GRAPH, { mode: 'git-graph' }, 'git-graph')
  ])
}

const harness = createServerHarness(mocks)

beforeEach(() => {
  vi.stubGlobal('window', { api: {} })
  mocks.streams = createFakeLayoutStreams()
  mocks.server = createFakeServerMain(mocks.streams, { [WT]: layout() })
  mocks.owners.clear()
  mocks.sessionCloses.length = 0
  mocks.localApplies.length = 0
  setFrameDrawnServerWorkspaces(ENV, new Set())
  resetMirroredTerminalHandlesForTests()
})

afterEach(() => {
  harness.uninstallAll()
  setFrameDrawnServerWorkspaces(ENV, new Set())
  resetMirroredTerminalHandlesForTests()
  vi.unstubAllGlobals()
})

async function drawn() {
  const store = harness.mirroredStore()
  harness.setServers(store, [CAPABLE])
  const executionHostId = toRuntimeExecutionHostId(ENV)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: catalog rows trimmed to the fields the owner resolution reads.
  store.setState({
    repos: [{ id: 'repo', executionHostId }],
    worktreesByRepo: { repo: [{ id: WT, repoId: 'repo', executionHostId }] }
  } as unknown as Partial<AppState>)
  expect(runtimeEnvironmentIdUnlessTwin(store.getState(), WT)).toBe(ENV)
  harness.install(store)
  mocks.server!.connect(mocks.streams!.openTo(ENV))
  await settle()
  const ids = () => (store.getState().unifiedTabsByWorktree[WT] ?? []).map((tab) => tab.id)
  expect(ids()).toEqual(expect.arrayContaining([COMMIT, UNSTAGED, GRAPH]))
  return { store, ids }
}

const serverIds = () => mocks.server!.layout(WT)!.tabs.map((tab) => tab.id)

describe('closing a rowless tab on a frame-drawn server workspace', () => {
  it('closes a whole-commit diff with x on the server layout, without session.tabs.close', async () => {
    const { store, ids } = await drawn()
    store.getState().closeUnifiedTab(COMMIT)
    await vi.waitFor(() => expect(serverIds()).not.toContain(COMMIT))
    await settle()
    expect(ids()).not.toContain(COMMIT)
    expect(mocks.server!.sent).toEqual([
      expect.objectContaining({ type: 'closeTabs', tabIds: [COMMIT] })
    ])
    expect(mocks.sessionCloses).toEqual([])
    expect(mocks.localApplies).toEqual([])
  })

  // Close Others / Close All / Close to the Right: a rowless tab waits on the server's answer,
  // and its frame redraws the workspace before a retirement held behind it would run.
  it.each([
    ['a whole-commit diff', COMMIT],
    ['a Git Graph tab', GRAPH]
  ])('bulk-closes %s and a single-file diff on the server', async (_name, rowless) => {
    const { store, ids } = await drawn()
    mocks.server!.answer = 'pending'
    store.getState().closeUnifiedTabs([rowless, UNSTAGED])
    // The row tab's host close goes now, as it did before any close waited on the server.
    await vi.waitFor(() => expect(mocks.sessionCloses).toEqual([UNSTAGED]))
    mocks.server!.release()
    await vi.waitFor(() => expect(serverIds()).not.toContain(rowless))
    expect(serverIds()).not.toContain(UNSTAGED)
    await settle()
    expect(ids()).not.toContain(rowless)
    expect(ids()).not.toContain(UNSTAGED)
    expect(mocks.server!.sent).toEqual([
      expect.objectContaining({ type: 'closeTabs', tabIds: [rowless] })
    ])
    expect(mocks.sessionCloses).toEqual([UNSTAGED])
    expect(mocks.localApplies).toEqual([])
  })

  it.each([
    ['a whole-commit diff', COMMIT],
    ['a Git Graph tab', GRAPH]
  ])(
    'retires %s once the server answers its bulk close: a reopen record, its content released',
    async (_name, rowless) => {
      const { store } = await drawn()
      const reopenIds = () =>
        (store.getState().recentlyClosedEditorTabsByWorktree[WT] ?? []).map((e) => e.reopenId)
      const openFileIds = () => store.getState().openFiles.map((file) => file.id)
      expect(openFileIds()).toContain(rowless)
      mocks.server!.answer = 'pending'
      store.getState().closeUnifiedTabs([rowless, UNSTAGED])
      await settle()
      // Still waiting on the server: the tab is drawn, so nothing of it is retired yet.
      expect(reopenIds()).not.toContain(rowless)
      expect(openFileIds()).toContain(rowless)
      mocks.server!.release()
      await vi.waitFor(() => expect(reopenIds()).toContain(rowless))
      expect(openFileIds()).not.toContain(rowless)
      expect(reopenIds()).toContain(UNSTAGED)
    }
  )
})
