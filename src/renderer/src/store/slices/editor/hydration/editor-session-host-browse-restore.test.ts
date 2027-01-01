import { afterEach, expect, it, vi } from 'vitest'
import {
  buildWorkspaceSessionPayload,
  SESSION_RELEVANT_FIELDS
} from '../../../../lib/workspace/persistence/workspace-session'
import { buildWorkspaceSessionPatch } from '../../../../lib/workspace/persistence/workspace-session-patch'
import { useAppStore } from '@/store'
import {
  drawTabsFromMain,
  type TabsDrawnFromMain
} from '../../tabs/tabs-drawn-from-main.test-fixture'
import { layoutApplyTestTransport } from '@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture'
import { observeLayoutFrameApply } from '@/runtime/workspace-layout/testing/workspace-layout-frame-apply-observer'
import { layoutFrameApplyErrors } from '@/runtime/workspace-layout/testing/workspace-layout-frame-apply-check.test-fixture'
import { buildWorkspaceSessionKeyedWrite } from '@/lib/workspace/persistence/workspace-session-keyed-write'
import { UNIFIED_TITLE_SCOPE } from '@/lib/workspace/persistence/workspace-session-title-partitions'
import { createUnifiedTabSessionCache } from '@/lib/workspace/persistence/workspace-session-unified-tabs'
import { saveWorkspaceLayout } from '#shared/workspace-layout/persistence/workspace-layout-save'
import { emptyLayoutBeside } from '#shared/workspace-layout/invariants/workspace-layout-model-rules'
import { restoreSavedMarkdownPreviews } from '#shared/workspace-layout/persistence/restore-saved-markdown-previews'
import { provideServerLayoutApplyRoutes } from '@/runtime/workspace-layout/server/server-layout-apply-routes'
import { publishWorkspaceLayout } from '#shared/workspace-layout/published-layout/workspace-layout-published'
import { remapOpenEditorTabsForPathChange } from '@/lib/editor/file-operations/remap-open-editor-tabs-for-path-change'
import { editorMoveOwnerFromContext } from '@/lib/editor/file-operations/open-editor-move-owner'
import { clearRuntimeCompatibilityCache } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { needsSavePromptOnClose } from '../buffers/editor-buffer-close-rule'
import { makeWorktree } from '../../worktrees/worktree.test-fixture'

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
vi.mock('sonner', () => ({ toast: { info: vi.fn(), success: vi.fn(), error: vi.fn() } }))

const WORKTREE_ID = 'repo-1::/workspace'
const WORKSPACE_FILE = '/workspace/src/a.ts'
const HOST_FILE = '/home/allen/README.md'

function prepareStore() {
  const store = useAppStore
  store.setState(store.getInitialState(), true)
  store.setState({
    repos: [
      { id: 'repo-1', path: '/workspace', displayName: 'Repo', badgeColor: '#000', addedAt: 0 }
    ],
    worktreesByRepo: {
      'repo-1': [makeWorktree({ id: WORKTREE_ID, repoId: 'repo-1', path: '/workspace' })]
    },
    activeWorktreeId: WORKTREE_ID
  })
  return store
}

let main: TabsDrawnFromMain | undefined

afterEach(() => {
  vi.unstubAllGlobals()
  main?.close()
  main = undefined
  observeLayoutFrameApply(null)
})

function savedByMain() {
  const layout = layoutApplyTestTransport.mainModel
  return layout && saveWorkspaceLayout({ ...emptyLayoutBeside(), layout })
}

function filesSavedByMain() {
  return savedByMain()?.openFilesByWorktree?.[WORKTREE_ID]?.map((file) => file.filePath)
}

async function openWorkspaceAndHostFiles(
  store: ReturnType<typeof prepareStore>,
  runtimeEnvironmentId: string | null = null
): Promise<void> {
  main = await drawTabsFromMain(store)
  store.getState().openFile(
    {
      filePath: WORKSPACE_FILE,
      relativePath: 'src/a.ts',
      worktreeId: WORKTREE_ID,
      language: 'typescript',
      mode: 'edit',
      runtimeEnvironmentId: null
    },
    { preview: false, suppressActiveRuntimeFallback: true }
  )
  store.getState().openFile(
    {
      filePath: HOST_FILE,
      relativePath: HOST_FILE,
      worktreeId: WORKTREE_ID,
      language: 'markdown',
      mode: 'edit',
      readOnly: true,
      hostBrowse: true,
      runtimeEnvironmentId
    },
    { preview: false, forceContentReload: true, suppressActiveRuntimeFallback: true }
  )
  await main.settle()
}

it('a Host file and its Markdown preview leave nothing in a whole or keyed save, or after a restart', async () => {
  const store = prepareStore()
  await openWorkspaceAndHostFiles(store)
  store.getState().openMarkdownPreview(
    {
      filePath: HOST_FILE,
      relativePath: HOST_FILE,
      worktreeId: WORKTREE_ID,
      language: 'markdown',
      runtimeEnvironmentId: null
    },
    { sourceFileId: HOST_FILE }
  )
  await main?.settle()
  const state = store.getState()
  expect(state.unifiedTabsByWorktree[WORKTREE_ID]).toHaveLength(3)
  // Main saves the preview's tab too, but has neither a view nor an id to rebuild it from.
  const model = layoutApplyTestTransport.mainModel
  expect(model?.workspaces[WORKTREE_ID]?.editorViews ?? {}).toEqual({})
  expect(state.openFiles.at(-1)).toMatchObject({ mode: 'markdown-preview', hostBrowse: true })
  const noWorktrees = { rootOf: () => undefined, idAt: () => undefined }
  expect(restoreSavedMarkdownPreviews(savedByMain()!, 'local', noWorktrees).views).toEqual({})
  // Orca Web keeps group places it has no tab for.
  vi.stubGlobal('window', { __ORCA_WEB_CLIENT__: true })

  const persisted = buildWorkspaceSessionPayload(state)
  const cache = createUnifiedTabSessionCache()
  buildWorkspaceSessionPatch(state, ['unifiedTabsByWorktree'], cache)
  const keyed = buildWorkspaceSessionKeyedWrite(
    state,
    new Map([[UNIFIED_TITLE_SCOPE, new Set([WORKTREE_ID])]]),
    cache
  )
  vi.unstubAllGlobals()

  const savedTabs = persisted.unifiedTabs?.[WORKTREE_ID] ?? []
  expect(savedTabs.map((tab) => tab.entityId)).toEqual([WORKSPACE_FILE])
  expect(persisted.tabGroups?.[WORKTREE_ID]).toMatchObject([
    { tabOrder: [savedTabs[0]?.id], activeTabId: null }
  ])
  expect(persisted.activeFileIdByWorktree?.[WORKTREE_ID]).toBeUndefined()
  expect(keyed?.entries?.unifiedTabs?.[WORKTREE_ID]).toEqual(savedTabs)
  expect(keyed?.entries?.tabGroups?.[WORKTREE_ID]).toEqual(persisted.tabGroups?.[WORKTREE_ID])

  const restarted = prepareStore()
  restarted.getState().hydrateTabsSession(persisted)
  restarted.getState().hydrateEditorSession(persisted)
  expect(
    restarted.getState().unifiedTabsByWorktree[WORKTREE_ID]?.map((tab) => tab.entityId)
  ).toEqual([WORKSPACE_FILE])
  expect(restarted.getState().openFiles.map((file) => file.filePath)).toEqual([WORKSPACE_FILE])
})

it('a Host file reopened writable is saved again, by the window and by main', async () => {
  const store = prepareStore()
  await openWorkspaceAndHostFiles(store)
  expect(filesSavedByMain()).toEqual([WORKSPACE_FILE])
  const before = store.getState()
  const cache = createUnifiedTabSessionCache()
  buildWorkspaceSessionPatch(before, ['unifiedTabsByWorktree'], cache)

  store.getState().openFile({
    filePath: HOST_FILE,
    relativePath: HOST_FILE,
    worktreeId: WORKTREE_ID,
    language: 'markdown',
    mode: 'edit',
    runtimeEnvironmentId: null
  })
  // Before main's next frame: only the file changed yet, not its tab.
  const after = store.getState()
  // The session writer patches only the fields whose references changed.
  const changed = SESSION_RELEVANT_FIELDS.filter((field) => before[field] !== after[field])
  const patch = buildWorkspaceSessionPatch(after, changed, cache)

  expect(after.openFiles[1]?.readOnly).toBeUndefined()
  expect(patch.openFilesByWorktree?.[WORKTREE_ID]?.map((file) => file.filePath)).toEqual([
    WORKSPACE_FILE,
    HOST_FILE
  ])
  expect(patch.unifiedTabs?.[WORKTREE_ID]?.map((tab) => tab.entityId)).toEqual([
    WORKSPACE_FILE,
    HOST_FILE
  ])
  await main?.settle()
  expect(filesSavedByMain()).toEqual([WORKSPACE_FILE, HOST_FILE])
})

it('a preview asked for after the source became editable, or a Host file, is saved as its source is', async () => {
  const store = prepareStore()
  await openWorkspaceAndHostFiles(store)
  const source = {
    filePath: HOST_FILE,
    relativePath: HOST_FILE,
    worktreeId: WORKTREE_ID,
    language: 'markdown',
    runtimeEnvironmentId: null
  }
  const noWorktrees = { rootOf: () => undefined, idAt: () => undefined }
  const restoredPreviews = () =>
    Object.keys(restoreSavedMarkdownPreviews(savedByMain()!, 'local', noWorktrees).views).length

  // As the project tree asks: without naming the open source.
  store.getState().openMarkdownPreview(source)
  await main?.settle()
  expect(restoredPreviews()).toBe(0)

  store.getState().openFile({ ...source, mode: 'edit' })
  store.getState().openMarkdownPreview(source, { sourceFileId: HOST_FILE })
  await main?.settle()
  expect(restoredPreviews()).toBe(1)
})

it('a Host file renamed from another workspace stays out of the save', async () => {
  const store = prepareStore()
  await openWorkspaceAndHostFiles(store)
  remapOpenEditorTabsForPathChange({
    fromPath: HOST_FILE,
    toPath: '/home/allen/NOTES.md',
    worktreePath: '/home/allen',
    worktreeId: 'repo-2::/home/allen',
    owner: editorMoveOwnerFromContext({ target: { kind: 'local' } }, 'repo-2::/home/allen')
  })
  await main?.settle()

  expect(store.getState().openFiles.map((file) => file.filePath)).toEqual([
    WORKSPACE_FILE,
    '/home/allen/NOTES.md'
  ])
  expect(filesSavedByMain()).toEqual([WORKSPACE_FILE])
})

it('unsaved text in a writable tab is asked about although a Host tab shows the same file', async () => {
  const store = prepareStore()
  await openWorkspaceAndHostFiles(store)
  const ownWorktreeId = 'repo-2::/home/allen'
  store.setState((state) => ({
    repos: [...state.repos, { ...state.repos[0]!, id: 'repo-2', path: '/home/allen' }],
    worktreesByRepo: {
      ...state.worktreesByRepo,
      'repo-2': [makeWorktree({ id: ownWorktreeId, repoId: 'repo-2', path: '/home/allen' })]
    }
  }))
  store.getState().openFile(
    {
      filePath: HOST_FILE,
      relativePath: 'README.md',
      worktreeId: ownWorktreeId,
      language: 'markdown',
      mode: 'edit',
      runtimeEnvironmentId: null
    },
    { preview: false, suppressActiveRuntimeFallback: true }
  )
  await main?.settle()
  const writable = store.getState().openFiles.find((file) => file.worktreeId === ownWorktreeId)!
  store.getState().setEditorDraft(writable.id, 'unsaved')
  store.getState().markFileDirty(writable.id, true)

  // The two share one buffer, and only the writable tab's text is ever saved.
  expect(store.getState().openFiles.find((file) => file.hostBrowse)?.isDirty).toBe(true)
  expect(needsSavePromptOnClose(store.getState(), writable.id)).toBe(true)
})

it('closing a Host tab leaves the workspace state a full rebuild from main gives', async () => {
  const store = prepareStore()
  const errors: string[] = []
  await openWorkspaceAndHostFiles(store)
  observeLayoutFrameApply((applied) => errors.push(...layoutFrameApplyErrors(applied)))

  store.getState().closeFile(HOST_FILE)
  await main?.settle()
  expect(store.getState().openFiles.map((file) => file.filePath)).toEqual([WORKSPACE_FILE])
  expect(errors).toEqual([])
})

it('a Host link to a file already open writable leaves its path and access alone', async () => {
  const store = prepareStore()
  await openWorkspaceAndHostFiles(store)
  const before = store.getState().openFiles[0]
  store.getState().openFile(
    {
      filePath: WORKSPACE_FILE,
      relativePath: WORKSPACE_FILE,
      worktreeId: WORKTREE_ID,
      language: 'typescript',
      mode: 'edit',
      readOnly: true,
      hostBrowse: true,
      terminalArtifactGrantId: 'grant-1',
      runtimeEnvironmentId: null
    },
    { preview: true, suppressActiveRuntimeFallback: true }
  )
  await main?.settle()
  expect(store.getState().openFiles[0]).toEqual(before)
})

it('a Host file reopened writable is saved by the paired server that holds its tab', async () => {
  const store = prepareStore()
  await openWorkspaceAndHostFiles(store, 'env-1')
  store.setState({
    worktreesByRepo: {
      'repo-1': [
        makeWorktree({
          id: WORKTREE_ID,
          repoId: 'repo-1',
          path: '/workspace',
          hostId: 'runtime:env-1'
        })
      ]
    }
  })
  vi.stubGlobal('window', {
    api: {
      runtimeEnvironments: {
        call: async ({ method, params }: { method: string; params?: unknown }) => {
          const status = createCompatibleRuntimeStatusResponse('env-1')
          if (method === 'status.get') {
            return status
          }
          const reply = await layoutApplyTestTransport.call(params)
          // No server stream is open, so a frame position would be waited for in vain.
          return { ok: true, result: { ...reply, frameSeq: undefined }, _meta: status._meta }
        }
      }
    }
  })
  // From here main stands in for the server, whose frames the local stream never draws.
  const serverModel = layoutApplyTestTransport.mainModel!
  main?.close()
  layoutApplyTestTransport.answerWith('apply')
  layoutApplyTestTransport.useMainModel(serverModel)
  const stopRoutes = provideServerLayoutApplyRoutes('env-1', () => ({
    environmentId: 'env-1',
    serverTabId: (id) => id,
    desktopTabId: (id) => id,
    redraw: () => {},
    serverLayout: () => {
      const model = layoutApplyTestTransport.mainModel
      const workspace = model?.workspaces[WORKTREE_ID]
      return workspace && publishWorkspaceLayout(workspace, model.hostId)
    }
  }))
  try {
    store.getState().openFile({
      filePath: HOST_FILE,
      relativePath: HOST_FILE,
      worktreeId: WORKTREE_ID,
      language: 'markdown',
      mode: 'edit',
      runtimeEnvironmentId: 'env-1'
    })
    await main?.settle()
    expect(filesSavedByMain()).toEqual([WORKSPACE_FILE, HOST_FILE])
  } finally {
    stopRoutes()
    clearRuntimeCompatibilityCache()
  }
})
