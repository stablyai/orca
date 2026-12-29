import { toast } from 'sonner'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { usePluginPanelsStore } from '@/store/plugins/catalog/plugin-contribution-catalog'
import {
  drawTabsFromMain,
  type TabsDrawnFromMain
} from '@/store/slices/tabs/tabs-drawn-from-main.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { AppState } from '@/store/types'
import type { Repo } from '#shared/repository/repo-types'
import type { PluginViewEditorCapture } from '#shared/plugins/view/plugin-view-protocol'
import { handlePluginViewRequest } from './plugin-view-request-handler'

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
// The drawn frame needs a real window; everything that opens, closes and removes is the app's own.
vi.mock('./plugin-view-editor-capture', () => ({
  captureOpenEditor: async (requestId: string) => ({ requestId, ok: true })
}))
vi.mock('@/store/plugins/file-editors/plugin-custom-editors', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  collectActivePluginCustomEditors: () => [{ pluginKey: 'p.draw', id: 'draw', key: 'p.draw/draw' }]
}))

const NOW = 1_000
const HOME = 'home::/home'
const DRAWINGS = 'drawings::/drawings'

const repo = (id: string, addedAt: number): Repo => ({
  id,
  path: `/${id}`,
  displayName: id,
  badgeColor: '#000',
  addedAt,
  kind: 'folder'
})
const workspace = (id: string) =>
  makeWorktree({ id: `${id}::/${id}`, repoId: id, path: `/${id}`, hostId: 'local' })

/** The projects main has saved: what `orca repo list` prints. */
let saved: Repo[]
let tabs: TabsDrawnFromMain

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  saved = [repo('home', 1)]
  vi.spyOn(toast, 'success').mockReturnValue('added')
  vi.spyOn(toast, 'info').mockReturnValue('already added')
  vi.stubGlobal('window', {
    api: {
      repos: {
        add: async ({ path }: { path: string }) => {
          const existing = saved.find((entry) => entry.path === path)
          const added = existing ?? repo(path.slice(1), NOW)
          saved = existing ? saved : [...saved, added]
          return { repo: added }
        },
        removeForHost: async ({ repoId }: { repoId: string }) => {
          saved = saved.filter((entry) => entry.id !== repoId)
        }
      },
      worktrees: {},
      gh: { enqueuePRRefresh: async () => {} },
      projects: { list: async () => [] },
      fs: {},
      pty: { kill: () => {} }
    },
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => true
  })
  usePluginPanelsStore.setState({ fetchPlugins: async () => {} })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the shot ignores what fetchWorktrees returns.
  useAppStore.setState({
    repos: saved,
    worktreesByRepo: { home: [workspace('home')] },
    activeWorktreeId: HOME,
    activeView: 'terminal',
    workspaceSessionReady: true,
    fetchWorktrees: vi.fn(async (repoId: string) => {
      useAppStore.setState((state) => ({
        worktreesByRepo: { ...state.worktreesByRepo, [repoId]: [workspace(repoId)] }
      }))
    })
  } as unknown as Partial<AppState>)
  tabs = await drawTabsFromMain(useAppStore)
})

afterEach(() => {
  tabs.close()
  useAppStore.setState(useAppStore.getInitialState(), true)
  usePluginPanelsStore.setState(usePluginPanelsStore.getInitialState(), true)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

async function openEditor(file: string, capture?: Partial<PluginViewEditorCapture>) {
  const reply = await handlePluginViewRequest({
    requestId: 'open',
    kind: 'open-editor',
    pluginKey: 'p.draw',
    editorId: 'draw',
    filePath: `/drawings/${file}`,
    fallbackFolder: '/drawings',
    ...(capture ? { capture: { captureId: 'shot', timeoutMs: 1, ...capture } } : {})
  })
  await tabs.settle()
  return reply
}
async function endCapture(captureId = 'shot') {
  const reply = await handlePluginViewRequest({ requestId: 'end', kind: 'end-capture', captureId })
  await tabs.settle()
  return reply
}
const projects = () => saved.map(({ id }) => id)
const openFiles = () => useAppStore.getState().openFiles.map(({ filePath }) => filePath)

it.each([
  ['a plain shot', {}],
  ['a copy shot', { scratch: true }]
] as const)('%s removes the project it added and shows the workspace before it', async (_, how) => {
  expect(await openEditor('a.draw', how)).toMatchObject({ ok: true })
  expect(projects()).toEqual(['home', 'drawings'])
  expect(useAppStore.getState().activeWorktreeId).toBe(DRAWINGS)

  expect(await endCapture()).toMatchObject({ ok: true })
  expect(projects()).toEqual(['home'])
  expect(useAppStore.getState().repos.map(({ id }) => id)).toEqual(['home'])
  expect(openFiles()).toEqual([])
  expect(useAppStore.getState().activeWorktreeId).toBe(HOME)
})

it('keeps a registered project this window had not listed yet', async () => {
  saved = [...saved, repo('drawings', 2)]
  expect(await openEditor('a.draw', {})).toMatchObject({ ok: true })
  await endCapture()
  expect(projects()).toEqual(['home', 'drawings'])
  expect(openFiles()).toEqual([])
})

it.each([
  ['an in-place shot', { keepOpen: true }],
  ['plugin open', undefined]
] as const)('%s keeps its tab and the project', async (_, how) => {
  expect(await openEditor('a.draw', how)).toMatchObject({ ok: true })
  await endCapture()
  expect(projects()).toEqual(['home', 'drawings'])
  expect(openFiles()).toEqual(['/drawings/a.draw'])
})

it('keeps the project while another file is open in it', async () => {
  await openEditor('a.draw', {})
  await openEditor('mine.draw')
  await endCapture()
  expect(projects()).toEqual(['home', 'drawings'])
  expect(openFiles()).toEqual(['/drawings/mine.draw'])
})

it('leaves the project to the last of two overlapping shots', async () => {
  await openEditor('a.draw', { captureId: 'first' })
  await openEditor('b.draw', { captureId: 'second' })
  await endCapture('first')
  expect(projects()).toEqual(['home', 'drawings'])
  expect(openFiles()).toEqual(['/drawings/b.draw'])

  await endCapture('second')
  expect(projects()).toEqual(['home'])
})

it('removes the project when the editor does not open', async () => {
  useAppStore.setState({ openFile: async () => undefined })
  expect(await openEditor('a.draw', {})).toMatchObject({ ok: false, code: 'editor_unavailable' })
  await endCapture()
  expect(projects()).toEqual(['home'])
  expect(useAppStore.getState().activeWorktreeId).toBe(HOME)
})
