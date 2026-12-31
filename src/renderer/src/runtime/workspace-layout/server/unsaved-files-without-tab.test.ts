import { toast } from 'sonner'
import { afterEach, expect, it, vi } from 'vitest'
import { registerPendingEditorFlush } from '@/store/slices/editor/buffers/editor-pending-flush'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { registerSessionWriteFlush } from '@/lib/workspace/persistence/open-draft-save'
import { recoverStrandedEditorDrafts } from '@/components/editor/model-lifetime/retention/stranded-editor-draft-recovery'
import { useAppStore } from '@/store/index'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { ownedEditorFileId } from '#shared/workspace-session/workspace-session-pane-ownership'
import type { LayoutCommand } from '#shared/workspace-layout/workspace-layout-command-types'
import type { PublishedWorkspaceLayout } from '#shared/workspace-layout/published-layout/workspace-layout-published'
import { setPureClientPartitionFrozen } from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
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
const fakes = vi.hoisted(
  (): {
    streams?: ReturnType<typeof createFakeLayoutStreams>
    server?: ReturnType<typeof createFakeServerMain>
    makeFile?: () => Promise<void>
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
      ? fakes.server!.reply(params.command)
      : { ok: true, result: {} }
}))

vi.mock('@/lib/editor/file-operations/create-untitled-markdown', () => ({
  createUntitledMarkdownFile: async (
    _path: string,
    _worktreeId: string,
    _connectionId: unknown,
    _target: unknown,
    options: { operationProvenance: unknown }
  ) => {
    await fakes.makeFile?.()
    return {
      ...record('a (recovered).txt'),
      isUntitled: true,
      mode: 'edit',
      operationProvenance: options.operationProvenance
    }
  }
}))

const record = (name: string) => ({
  filePath: `/srv/${name}`,
  relativePath: name,
  worktreeId: WS,
  language: 'plaintext'
})
const idOf = (name: string) => ownedEditorFileId(`/srv/${name}`, WS, SERVER)
const openFile = (name: string, isDirty: boolean): OpenFile => ({
  ...record(name),
  id: idOf(name),
  mode: 'edit',
  isDirty,
  runtimeEnvironmentId: SERVER
})
const layout: PublishedWorkspaceLayout = {
  worktreeId: WS,
  groups: [{ id: 'group', tabIds: ['shown'] }],
  groupLayout: { type: 'leaf', groupId: 'group' },
  tabs: [
    {
      id: 'shown',
      kind: 'editor',
      entityId: '/srv/shown.txt',
      executionHostId: 'local',
      createdAt: 1,
      customTitle: null,
      color: null
    }
  ],
  editorFiles: [record('shown.txt')],
  browserTabs: []
}

let stop = (): void => {}
afterEach(() => {
  stop()
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  fakes.makeFile = undefined
})

function pairedServer(firstLayout = layout) {
  const streams = createFakeLayoutStreams()
  const server = createFakeServerMain(streams, { [WS]: firstLayout })
  Object.assign(fakes, { streams, server })
  vi.stubGlobal('window', {
    api: { session: {} },
    location: { protocol: 'file:' },
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => true
  })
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
        executionHostId: `runtime:${SERVER}`
      }
    ],
    worktreesByRepo: {
      there: [makeWorktree({ id: WS, repoId: 'there', path: '/srv', hostId: `runtime:${SERVER}` })]
    },
    runtimeEnvironments: [runtimeEnvironment(SERVER, 'r1', 1)],
    runtimeEnvironmentCatalogHydrated: true,
    runtimeStatusByEnvironmentId: new Map([[SERVER, runtimeStatusEntry('r1', true)]]),
    activeWorktreeId: WS,
    activeWorkspaceExecutionHostId: `runtime:${SERVER}`
  })
  return { streams, server }
}

it.each([
  ['at once', layout],
  [
    'once a tab opens there',
    { ...layout, groups: [], groupLayout: undefined, tabs: [], editorFiles: [] }
  ]
])(
  'gives a restored file with unsaved text its tab on the server %s',
  async (_when, firstLayout) => {
    const { streams, server } = pairedServer(firstLayout)
    useAppStore.setState({
      openFiles: [openFile('hidden.txt', true), openFile('clean.txt', false)],
      editorDrafts: { [idOf('hidden.txt')]: 'typed' }
    })
    stop = installServerLayoutFrames(useAppStore)
    server.connect(streams.openTo(SERVER))
    await settle()
    if (firstLayout !== layout) {
      server.change(WS, layout)
    }
    await settle()
    await settle()

    const { unifiedTabsByWorktree, editorDrafts } = useAppStore.getState()
    expect(unifiedTabsByWorktree[WS]?.map((tab) => tab.entityId)).toEqual([
      idOf('shown.txt'),
      idOf('hidden.txt')
    ])
    expect(editorDrafts[idOf('hidden.txt')]).toBe('typed')
    expect(server.sent.map((command) => command.type)).toEqual(['openEditorTab'])
  }
)

it('keeps a recovered text when the server stream is replaced while its file is made', async () => {
  const { streams, server } = pairedServer()
  const made: (() => void)[] = []
  fakes.makeFile = () => new Promise<void>((resolve) => made.push(resolve))
  registerSessionWriteFlush(async () => {})
  useAppStore.setState({
    startupWorktreeRefreshCompleted: true,
    strandedEditorDrafts: {
      [WS]: [{ ...record('a.txt'), dirtyDraftContent: 'typed', runtimeEnvironmentId: SERVER }]
    }
  })
  recoverStrandedEditorDrafts()
  stop = installServerLayoutFrames(useAppStore)
  server.connect(streams.openTo(SERVER))
  await vi.waitFor(() => expect(made).toHaveLength(1))

  useAppStore.setState({ runtimeEnvironments: [runtimeEnvironment(SERVER, 'r1', 2)] })
  await settle()
  made[0]()
  await settle()
  server.connect(streams.openTo(SERVER))
  await vi.waitFor(() => expect(made).toHaveLength(2))
  made[1]()
  await settle()
  await settle()

  const { openFiles, editorDrafts, unifiedTabsByWorktree } = useAppStore.getState()
  const recovered = openFiles.find((file) => editorDrafts[file.id] === 'typed')
  expect(unifiedTabsByWorktree[WS]?.map((tab) => tab.entityId)).toContain(recovered?.id)
})

const twoTabs: PublishedWorkspaceLayout = {
  ...layout,
  groups: [{ id: 'group', tabIds: ['shown', 'two'] }],
  tabs: [...layout.tabs, { ...layout.tabs[0]!, id: 'two', entityId: '/srv/two.txt' }],
  editorFiles: [record('shown.txt'), record('two.txt')]
}

/** This desktop with `typed` unsaved in shown.txt, which its main can still hand back late. */
async function typedInShownFile(firstLayout: PublishedWorkspaceLayout, typed: string) {
  const { streams, server } = pairedServer(firstLayout)
  registerSessionWriteFlush(async () => {})
  Object.assign(window.api.session, {
    setPureClientFrozen: async () => setPureClientPartitionFrozen(SERVER, true),
    savePureClientDesktopOverlay: async () => true,
    flush: async () => {},
    get: async () => {
      const file = {
        ...record('shown.txt'),
        runtimeEnvironmentId: SERVER,
        fromProjectMove: true,
        dirtyDraftContent: typed
      }
      // Answers late: the text is in its new tab by then.
      while (Object.keys(useAppStore.getState().strandedEditorDrafts).length > 0) {
        await settle()
      }
      return { openFilesByWorktree: { [WS]: [file] } }
    }
  })
  useAppStore.setState({
    startupWorktreeRefreshCompleted: true,
    openFiles: [openFile('shown.txt', true)],
    editorDrafts: { [idOf('shown.txt')]: typed }
  })
  recoverStrandedEditorDrafts()
  stop = installServerLayoutFrames(useAppStore)
  server.connect(streams.openTo(SERVER))
  await settleAll()
  return server
}

async function settleAll(): Promise<void> {
  for (let turn = 0; turn < 10; turn += 1) {
    await settle()
  }
}

/** Every unsaved text with the tab that shows it, and the texts no tab shows. */
function unsavedTexts() {
  const state = useAppStore.getState()
  const { openFiles, editorDrafts, strandedEditorDrafts } = state
  const inBar = new Set(state.groupsByWorktree[WS]?.flatMap(({ tabOrder }) => tabOrder))
  const tabs = (state.unifiedTabsByWorktree[WS] ?? []).filter(({ id }) => inBar.has(id))
  return {
    inTabs: tabs.flatMap(({ id, entityId }) => {
      const file = openFiles.find((open) => open.id === entityId)
      return file?.isDirty ? [{ id, name: file.relativePath, text: editorDrafts[file.id] }] : []
    }),
    waiting: Object.values(strandedEditorDrafts).flatMap((drafts) =>
      drafts.map(({ dirtyDraftContent }) => dirtyDraftContent)
    )
  }
}

it.each([
  ['one of its tabs', twoTabs],
  ['its last tab', layout]
])(
  'keeps the text typed here when another client closes %s, and opens it only once by itself',
  async (_which, firstLayout) => {
    const notice = vi.spyOn(toast, 'warning').mockReturnValue('notice')
    const makeFile = vi.fn(async () => {})
    fakes.makeFile = makeFile
    const server = await typedInShownFile(firstLayout, 'typed here')
    const closeElsewhere = async (tabId: string): Promise<void> => {
      await server.reply({ type: 'closeTabs', workspace: WS, tabIds: [tabId] })
      await settleAll()
    }
    const recovered = { name: 'a (recovered).txt', text: 'typed here' }

    await closeElsewhere('shown')
    expect(unsavedTexts()).toMatchObject({ inTabs: [recovered], waiting: [] })
    expect(makeFile).toHaveBeenCalledOnce()
    expect(notice).not.toHaveBeenCalled()

    await closeElsewhere(unsavedTexts().inTabs[0]!.id)
    expect(unsavedTexts()).toEqual({ inTabs: [], waiting: ['typed here'] })
    expect(makeFile).toHaveBeenCalledOnce()
    expect(notice).toHaveBeenCalledOnce()

    const { onClick } = Object.assign({ onClick: () => {} }, notice.mock.calls[0]![1]!.action)
    Reflect.apply(onClick, undefined, [])
    await settleAll()
    expect(unsavedTexts()).toMatchObject({ inTabs: [recovered], waiting: [] })
    expect(JSON.stringify(server.sent)).not.toContain('typed here')
  }
)

it("keeps what an editor has not handed over yet when another client closes the file's tab", async () => {
  const server = await typedInShownFile(twoTabs, 'typed')
  const unregister = registerPendingEditorFlush(idOf('shown.txt'), () =>
    useAppStore.getState().setEditorDraft(idOf('shown.txt'), 'typed and more')
  )
  await server.reply({ type: 'closeTabs', workspace: WS, tabIds: ['shown'] })
  await settleAll()
  unregister()
  expect(unsavedTexts()).toMatchObject({ inTabs: [{ text: 'typed and more' }], waiting: [] })
})

it.each([
  ["closed here with Don't Save", 'typed here', true],
  ['emptied here', '', false]
])('opens no copy of a file %s', async (_how, typed, closedHere) => {
  const server = await typedInShownFile(twoTabs, typed)
  if (closedHere) {
    useAppStore.getState().closeFile(idOf('shown.txt'), { discardUnsavedDraft: true })
  }
  await server.reply({ type: 'closeTabs', workspace: WS, tabIds: ['shown'] })
  await settleAll()
  expect(unsavedTexts()).toEqual({ inTabs: [], waiting: [] })
  expect(useAppStore.getState().openFiles.map(({ id }) => id)).toEqual([idOf('two.txt')])
})
