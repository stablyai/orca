// @vitest-environment happy-dom
import { createElement, useContext } from 'react'
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as windowTabStart from '@/store/terminals/tabs/creation/window-tab-start-in-main'
import { useFileExplorerNodeCommands } from '../mutations/use-file-explorer-node-commands'
import { createFileExplorerRowProjection } from '../tree/file-explorer-row-projection'
import * as botWorkspace from '@/components/bots/bot-workspace'
import {
  FileExplorerWorkspace,
  useExplorerOpenFile,
  useFileExplorerWorkspace
} from './file-explorer-workspace'
import { makeBot } from '@/components/automations/automations-page-fixtures'
import { selectEditorExternalWatchTargets } from '@/components/editor/external-changes/watching/editor-external-watch-targets'
import { publishBots, readBots, stampBotHost } from '@/lib/bot-catalog-snapshot'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { resolveBotExplorer } from '@/store/slices/right-sidebar/bot-explorer'
import { drawTabsFromMain } from '@/store/slices/tabs/tabs-drawn-from-main.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { Project } from '../../../../../../shared/project/project-types'
import { getFileExplorerOperationOwnerFromState } from './file-explorer-operation-owner'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeRpcClientWithLayoutApply(await importOriginal())
)
vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeLayoutClientWithTestFrames(await importOriginal())
)

const initial = useAppStore.getState()
const originalBots = readBots()
const home = 'folder:home'
const bot = makeBot({ folderWorkspaceId: 'home', projectId: 'app' })
const project: Project = {
  id: 'app',
  displayName: 'App',
  badgeColor: '',
  createdAt: 0,
  updatedAt: 0,
  sourceRepoIds: ['code']
}
const repo = { id: 'code', path: '/code', displayName: 'Code', badgeColor: '', addedAt: 0 }
const root = makeWorktree({
  repoId: 'code',
  id: 'code::/code',
  path: '/code',
  isMainWorktree: true
})
const child = makeWorktree({ repoId: 'code', id: 'code::/child', path: '/child' })
const choice = { projectId: 'app', worktreeId: root.id }
const catalog = {
  ...initial,
  activeWorktreeId: home,
  activeWorkspaceExecutionHostId: 'local' as const,
  folderWorkspaces: [
    makeFolderWorkspace({ id: 'home', folderPath: '/home', executionHostId: 'local' })
  ],
  projects: [project],
  repos: [repo],
  worktreesByRepo: { code: [child, root] }
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  publishBots(originalBots)
  useAppStore.setState(initial, true)
})

describe('Bot Files workspace ownership', () => {
  it('starts at Home, resolving only registered roots and deduplicating member and setup references', () => {
    const notes = {
      ...repo,
      id: 'notes',
      kind: 'folder' as const,
      path: '/notes',
      displayName: 'Notes'
    }
    const scope = resolveBotExplorer(
      {
        ...catalog,
        projects: [
          {
            ...project,
            members: [
              { id: 'm1', displayName: 'Notes', kind: 'folder', repoId: 'notes' },
              { id: 'm2', displayName: 'Docs', kind: 'folder', sourcePath: '/docs' },
              { id: 'm3', displayName: 'Unregistered', kind: 'folder', sourcePath: '/private' }
            ]
          }
        ],
        projectHostSetups: [
          {
            ...repo,
            projectId: 'app',
            repoId: 'code',
            hostId: 'local',
            setupMethod: 'legacy-repo',
            setupState: 'ready',
            createdAt: 0,
            updatedAt: 0
          }
        ],
        repos: [repo, notes],
        worktreesByRepo: {
          ...catalog.worktreesByRepo,
          notes: [
            makeWorktree({
              id: 'notes::/notes',
              repoId: 'notes',
              path: '/notes',
              isMainWorktree: true
            })
          ]
        },
        folderWorkspaces: [
          ...catalog.folderWorkspaces,
          makeFolderWorkspace({
            id: 'docs',
            folderPath: '/docs',
            name: 'Docs',
            executionHostId: 'local'
          })
        ]
      },
      [bot]
    )
    expect(scope?.effectiveWorktreeId).toBe(home)
    expect(scope?.targets).toEqual([
      { value: 'code::/code', label: 'Code' },
      { value: 'notes::/notes', label: 'Notes' },
      { value: 'folder:docs', label: 'Docs' }
    ])
  })

  it('adds only the parent name to duplicate labels across path styles', () => {
    const repos = [
      { ...repo, id: 'one', path: '/team/frontend/code' },
      { ...repo, id: 'two', path: 'C:/team/backend/code' },
      { ...repo, id: 'three', path: '/team/docs', displayName: 'Docs' }
    ]
    const scope = resolveBotExplorer(
      {
        ...catalog,
        repos,
        projects: [{ ...project, sourceRepoIds: ['one', 'two', 'three'] }],
        worktreesByRepo: Object.fromEntries(
          repos.map(({ id, path }) => [id, [{ ...root, id: `${id}::${path}`, repoId: id, path }]])
        )
      },
      [bot]
    )
    expect(scope?.targets.map((target) => target.label)).toEqual([
      'Code · frontend',
      'Code · backend',
      'Docs'
    ])
  })

  it('rejects missing roots, host collisions, remote ownership and teammate views', () => {
    expect(resolveBotExplorer(catalog, [makeBot({ folderWorkspaceId: 'home' })], choice)).toBeNull()
    expect(
      resolveBotExplorer({ ...catalog, worktreesByRepo: { code: [child] } }, [bot], choice)
    ).toBeNull()
    expect(
      resolveBotExplorer({ ...catalog, repos: [{ ...repo, connectionId: 'away' }] }, [bot], choice)
    ).toBeNull()
    expect(
      resolveBotExplorer(
        {
          ...catalog,
          worktreesByRepo: {
            code: [root, { ...root, hostId: 'runtime:away', runtimeOwnerEnvironmentId: 'away' }]
          }
        },
        [bot],
        choice
      )
    ).toBeNull()
    expect(resolveBotExplorer(catalog, [stampBotHost('runtime:away', bot)], choice)).toBeNull()
    const viewer = {
      ...bot,
      shareViewer: { accountId: 'teammate', ownerName: null, teammates: [] }
    }
    expect(resolveBotExplorer(catalog, [viewer], choice)).toBeNull()
    const view = 'person:home:bot-ops:teammate'
    expect(resolveBotExplorer({ ...catalog, activeWorktreeId: view }, [bot], choice)).toBeNull()
    expect(getFileExplorerOperationOwnerFromState(catalog, view)).toMatchObject({
      kind: 'runtime',
      readOnly: true
    })
  })

  it('places a project preview on the Bot page while keeping its content owner', async ({
    onTestFinished
  }) => {
    vi.spyOn(botWorkspace, 'useWorkspaceAgents').mockReturnValue([bot])
    useAppStore.setState(catalog)
    const main = await drawTabsFromMain(useAppStore)
    onTestFinished(() => main.close())
    const { result } = renderHook(
      () => ({
        workspace: useContext(FileExplorerWorkspace),
        open: useExplorerOpenFile()
      }),
      {
        wrapper: function Explorer({ children }) {
          return createElement(
            FileExplorerWorkspace.Provider,
            { value: useFileExplorerWorkspace() },
            children
          )
        }
      }
    )
    expect(result.current.workspace.worktreeId).toBe(home)
    act(() => useAppStore.getState().setBotExplorerChoice(home, choice))
    expect(result.current.workspace.worktreeId).toBe('code::/code')
    await act(async () => {
      await result.current.open(
        {
          worktreeId: root.id,
          filePath: '/code/app.ts',
          relativePath: 'app.ts',
          language: 'typescript',
          mode: 'edit'
        },
        { preview: true, suppressActiveRuntimeFallback: true }
      )
      await main.settle()
    })
    const state = useAppStore.getState()
    expect(state.activeWorktreeId).toBe(home)
    expect(state.openFiles.find((file) => file.id === state.activeFileId)).toMatchObject({
      worktreeId: 'code::/code',
      filePath: '/code/app.ts'
    })
    expect(
      state.unifiedTabsByWorktree[home].some((tab) => tab.entityId === state.activeFileId)
    ).toBe(true)
    act(() => useAppStore.setState({ worktreesByRepo: { code: [child] } }))
    expect(result.current.workspace.worktreeId).toBe(home)
    expect(result.current.workspace.placementWorkspaceId).toBeUndefined()
  })

  it('opens a terminal on the Bot page with the selected project directory as cwd', async ({
    onTestFinished
  }) => {
    vi.spyOn(botWorkspace, 'useWorkspaceAgents').mockReturnValue([bot])
    // Use real tab creation and layout frames without starting a PTY in the test.
    vi.spyOn(windowTabStart, 'windowTabStartsInMain').mockReturnValue(false)
    useAppStore.setState({ ...catalog, botExplorerByWorkspace: { [home]: choice } })
    const main = await drawTabsFromMain(useAppStore)
    onTestFinished(() => main.close())
    const node = {
      name: 'src',
      path: '/code/src',
      relativePath: 'src',
      isDirectory: true,
      depth: 0
    }
    const noop = () => {}
    const { result } = renderHook(
      () =>
        useFileExplorerNodeCommands({
          activeWorktreeId: root.id,
          worktreePath: root.path,
          activeRepo: repo,
          containerRef: { current: null },
          rowProjection: createFileExplorerRowProjection([node]),
          rowExpandedPaths: new Set(),
          selectedPaths: new Set(),
          selectedNode: node,
          selectRowWithModifiers: noop,
          moveSelection: noop,
          inlineInput: null,
          startRename: noop,
          requestDelete: noop,
          requestDeleteAll: noop,
          refreshDir: async () => {},
          handleClick: noop,
          toggleDir: noop,
          scrollToIndex: noop,
          pathOwner: 'local'
        }),
      {
        wrapper: function Explorer({ children }) {
          return createElement(
            FileExplorerWorkspace.Provider,
            { value: useFileExplorerWorkspace() },
            children
          )
        }
      }
    )
    await act(async () => {
      result.current.handleOpenInTerminal(node)
      await main.settle()
    })
    const state = useAppStore.getState()
    expect(state.activeWorktreeId).toBe(home)
    expect(state.tabsByWorktree[home]).toMatchObject([
      { worktreeId: home, startupCwd: '/code/src' }
    ])
    expect(state.activeTabId).toBe(state.tabsByWorktree[home][0].id)
    expect(state.tabsByWorktree[root.id] ?? []).toEqual([])
  })

  it('routes search and the sidebar watch to the selected root across navigation, without changing Home', () => {
    publishBots([bot])
    useAppStore.setState({ ...catalog, rightSidebarOpen: true, rightSidebarTab: 'explorer' })
    const actions = useAppStore.getState()
    actions.setBotExplorerChoice(home, choice)
    useAppStore.setState({ activeWorktreeId: 'folder:another' })
    actions.showRightSidebarSearch({ query: 'other' })
    useAppStore.setState({ activeWorktreeId: home })
    actions.showRightSidebarSearch({ query: 'token', includePattern: 'src/**' })
    const state = useAppStore.getState()
    const scope = resolveBotExplorer(state, readBots(), state.botExplorerByWorkspace[home])
    expect(state.activeWorktreeId).toBe(home)
    expect(state.fileSearchStateByWorktree[home]).toBeUndefined()
    expect(state.fileSearchStateByWorktree['folder:another'].query).toBe('other')
    expect(state.fileSearchStateByWorktree[root.id]).toMatchObject({
      query: 'token',
      includePattern: 'src/**'
    })
    expect(selectEditorExternalWatchTargets(state, [], scope?.effectiveWorktreeId).targets).toEqual(
      [
        {
          worktreeId: 'code::/code',
          worktreePath: '/code',
          connectionId: undefined,
          runtimeEnvironmentId: null
        }
      ]
    )
    actions.showRightSidebarFiles()
    expect(useAppStore.getState().fileSearchStateByWorktree[root.id].query).toBe('')
    expect(
      resolveBotExplorer(state, [bot], { ...choice, worktreeId: child.id })?.effectiveWorktreeId
    ).toBe(home)
    expect(
      resolveBotExplorer(state, [bot], { ...choice, projectId: 'old' })?.effectiveWorktreeId
    ).toBe(home)
    publishBots([{ ...bot, projectId: undefined }])
    actions.showRightSidebarSearch({ query: 'home' })
    expect(useAppStore.getState().fileSearchStateByWorktree[home].query).toBe('home')
  })
})
