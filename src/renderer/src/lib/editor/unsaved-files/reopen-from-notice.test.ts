import { toast } from 'sonner'
import type * as RuntimeRpcCall from '@/runtime/rpc/calls/runtime-rpc-call'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  runtimeEnvironment,
  runtimeStatusEntry
} from '@/runtime/workspace-layout/server/testing/server-layout-frames.test-fixture'
import { registerSessionWriteFlush } from '@/lib/workspace/persistence/open-draft-save'
import { takeRecentWorkspaceSwitchWake } from '@/lib/workspace/activation/workspace-switch-user-act'
import {
  drawTabsFromMain,
  type TabsDrawnFromMain
} from '@/store/slices/tabs/tabs-drawn-from-main.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { useAppStore } from '@/store/index'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { showClosedUnsavedFilesToast } from './closed-unsaved-files-toast'

const guest = vi.hoisted(() => ({ tried: new Array<string>(), refuses: new Set<string>() }))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (original) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeRpcClientWithLayoutApply({
    ...(await original<typeof RuntimeRpcCall>()),
    callRuntimeRpc: vi.fn().mockResolvedValue({ ok: true, result: {} })
  })
)
vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', async (original) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeLayoutClientWithTestFrames(await original())
)
vi.mock('@/lib/editor/file-operations/create-untitled-markdown', () => ({
  createUntitledMarkdownFile: async (
    path: string,
    worktreeId: string,
    _connectionId: unknown,
    _target: unknown,
    options: { recoveredDocument: { from?: string } }
  ) => {
    guest.tried.push(`${path} from ${options.recoveredDocument.from}`)
    if (guest.refuses.has(path)) {
      throw new Error('out of reach')
    }
    const relativePath = 'recovered.ts'
    const filePath = `${path}/${relativePath}`
    return { filePath, relativePath, worktreeId, language: 'typescript', mode: 'edit' }
  }
}))

const SERVER: ExecutionHostId = 'runtime:server'
let main: TabsDrawnFromMain | undefined
let notice: Parameters<typeof toast.warning>[1]

async function setUp(
  host: ExecutionHostId,
  activeWorktreeId: string | null,
  elseHost: ExecutionHostId = 'local'
): Promise<void> {
  const at = (repoId: string, path: string, hostId: ExecutionHostId) =>
    makeWorktree({ id: `${repoId}::${path}`, repoId, path, hostId })
  const repo = (id: string, executionHostId: ExecutionHostId) => ({
    id,
    path: `/${id}`,
    displayName: id,
    badgeColor: 'blue',
    addedAt: 0,
    executionHostId
  })
  useAppStore.setState({
    refreshGitHubForWorktreeIfStale: () => {},
    hydrationSucceeded: true,
    workspaceSessionReady: true,
    repos: [repo('own', host), repo('else', elseHost)],
    worktreesByRepo: { own: [at('own', '/own', host)], else: [at('else', '/else', elseHost)] },
    runtimeEnvironments: [runtimeEnvironment('server', 'r1', 1)],
    runtimeEnvironmentCatalogHydrated: true,
    activeWorktreeId,
    activeWorkspaceExecutionHostId: activeWorktreeId ? elseHost : null
  })
  main = await drawTabsFromMain(useAppStore)
  showClosedUnsavedFilesToast([goneText('own::/docs', host)], 'docs', 0)
}

function goneText(worktreeId: string, host: ExecutionHostId = 'local') {
  const file = { fileId: worktreeId, filePath: '/docs/a.ts', content: 'text' }
  const draft = {
    filePath: file.filePath,
    relativePath: 'a.ts',
    worktreeId,
    language: 'typescript',
    dirtyDraftContent: 'text',
    ...(host === SERVER ? { runtimeEnvironmentId: 'server' } : {})
  }
  return { ...file, draft }
}

function clickReopen(): void {
  const { onClick } = Object.assign({ onClick: () => {} }, notice?.action)
  Reflect.apply(onClick, undefined, [{ preventDefault() {} }])
}

const openedIn = () => useAppStore.getState().openFiles.map(({ worktreeId }) => worktreeId)

beforeEach(() => {
  guest.tried.length = 0
  guest.refuses.clear()
  registerSessionWriteFlush(async () => {})
  vi.spyOn(toast, 'warning').mockImplementation((_title, options) => {
    notice = options
    return 'notice'
  })
  vi.spyOn(toast, 'dismiss').mockReturnValue('notice')
  vi.spyOn(toast, 'error').mockReturnValue('error')
  vi.stubGlobal('window', {
    api: { session: { flush: async () => {} }, fs: {} },
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => true
  })
})
afterEach(() => {
  notice?.onDismiss?.({ id: 'notice' })
  main?.close()
  main = undefined
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it.each([null, 'else::/else'])(
  'opens the text in its own project and shows it there, with %s active',
  async (active) => {
    await setUp('local', active)
    clickReopen()
    await vi.waitFor(() => expect(toast.dismiss).toHaveBeenCalledWith('notice'))
    expect(guest.tried).toEqual(['/own from docs'])
    expect(useAppStore.getState()).toMatchObject({
      activeWorktreeId: 'own::/own',
      activeFileId: '/own/recovered.ts'
    })
    // The user picked a text, not this workspace: its terminals must not start a stopped distro.
    expect(takeRecentWorkspaceSwitchWake('own::/own', 'pane')).toBe(false)
  }
)

it('leaves a server that is off alone and opens its text in the active workspace', async () => {
  await setUp(SERVER, 'else::/else')
  clickReopen()
  await vi.waitFor(() => expect(openedIn()).toEqual(['else::/else']))
  expect(guest.tried).toEqual(['/else from own'])
})

it('opens the text in the active workspace when its own project refuses it', async () => {
  guest.refuses.add('/own')
  await setUp('local', 'else::/else')
  clickReopen()
  await vi.waitFor(() => expect(openedIn()).toEqual(['else::/else']))
  expect(guest.tried).toEqual(['/own from docs', '/else from own'])
})

it('keeps the notice while no workspace takes the text', async () => {
  guest.refuses.add('/own').add('/else')
  await setUp('local', 'else::/else')
  clickReopen()
  await vi.waitFor(() => expect(toast.error).toHaveBeenCalled())
  expect(toast.dismiss).not.toHaveBeenCalled()
  guest.refuses.clear()
  clickReopen()
  await vi.waitFor(() => expect(openedIn()).toEqual(['own::/own']))
})

it('starts no server that is off, not even the one of the active workspace', async () => {
  await setUp(SERVER, null)
  useAppStore.setState({ activeWorktreeId: 'own::/own', activeWorkspaceExecutionHostId: SERVER })
  clickReopen()
  await vi.waitFor(() => expect(toast.error).toHaveBeenCalled())
  expect(guest.tried).toEqual([])
  useAppStore.setState({
    runtimeStatusByEnvironmentId: new Map([['server', runtimeStatusEntry('r1', true)]])
  })
  clickReopen()
  await vi.waitFor(() => expect(guest.tried).toEqual(['/own from docs']))
})

it('leaves an active workspace alone whose server is off, though the text is not from there', async () => {
  guest.refuses.add('/own')
  await setUp('local', 'else::/else', SERVER)
  clickReopen()
  await vi.waitFor(() => expect(toast.error).toHaveBeenCalled())
  expect(guest.tried).toEqual(['/own from docs'])
})

it('lets go of the saved copy only of the text that opened', async () => {
  guest.refuses.add('/else')
  await setUp('local', 'else::/else')
  const texts = ['own::/gone', 'unlisted::/gone'].map((id) => {
    const text = goneText(id)
    return { ...text, draft: { ...text.draft, workspaceMissing: true as const } }
  })
  useAppStore.setState({
    strandedEditorDrafts: Object.fromEntries(texts.map(({ draft }) => [draft.worktreeId, [draft]]))
  })
  notice?.onDismiss?.({ id: 'notice' })
  showClosedUnsavedFilesToast(texts, 'gone', 0)
  clickReopen()
  await vi.waitFor(() => expect(toast.error).toHaveBeenCalled())
  expect(openedIn()).toEqual(['own::/own'])
  expect(Object.keys(useAppStore.getState().strandedEditorDrafts)).toEqual(['unlisted::/gone'])
})
