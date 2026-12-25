import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  runtimeEnvironment,
  runtimeStatusEntry,
  settle
} from '@/runtime/workspace-layout/server/testing/server-layout-frames.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { useAppStore } from '@/store/index'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { getDefaultWorkspaceSession } from '../../../../../../shared/orca-profiles/constants'
import { workspaceIdentityOf } from '../../../../../../shared/window-ownership/window-claims'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { PersistedOpenFile } from '../../../../../../shared/workspace-session/workspace-session-state-types'
import { recoverStrandedEditorDrafts } from './stranded-editor-draft-recovery'

const created = vi.hoisted((): string[] => [])
const files = vi.hoisted(() => new Map<string, number>())
const main = vi.hoisted((): { refusals: (() => void)[] | null } => ({ refusals: null }))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (original) => ({
  ...(await original<object>()),
  callRuntimeRpc: async () => {
    if (!main.refusals) {
      return { ok: true, result: {} }
    }
    await new Promise<void>((resolve) => main.refusals?.push(resolve))
    return { ok: false, code: 'window_not_owned' }
  }
}))
vi.mock('@/lib/editor/file-operations/create-untitled-markdown', () => ({
  createUntitledMarkdownFile: async (
    path: string,
    worktreeId: string,
    _connectionId: unknown,
    _target: unknown,
    { operationProvenance }: { operationProvenance: unknown }
  ) => {
    const relativePath = `recovered-${created.length}.ts`
    created.push(path)
    files.set(`${path}/${relativePath}`, 0)
    return {
      filePath: `${path}/${relativePath}`,
      relativePath,
      worktreeId,
      language: 'typescript',
      isUntitled: true,
      mode: 'edit',
      operationProvenance
    }
  }
}))

const SERVER: ExecutionHostId = 'runtime:server'
const repo = (id: string, executionHostId: ExecutionHostId) => ({
  id,
  path: `/${id}`,
  displayName: id,
  badgeColor: 'blue',
  addedAt: 0,
  executionHostId
})
const draft = (dirtyDraftContent: string, runtimeEnvironmentId?: string): PersistedOpenFile => ({
  filePath: '/old/a.ts',
  relativePath: 'a.ts',
  worktreeId: 'unused',
  language: 'typescript',
  dirtyDraftContent,
  ...(runtimeEnvironmentId ? { runtimeEnvironmentId } : {})
})
const recovered = () => {
  const { openFiles, editorDrafts } = useAppStore.getState()
  return Object.fromEntries(openFiles.map((file) => [editorDrafts[file.id], file.worktreeId]))
}

beforeEach(() => {
  created.length = 0
  files.clear()
  main.refusals = null
  vi.stubGlobal('window', {
    api: {
      session: {},
      fs: {
        stat: async ({ filePath }: { filePath: string }) => ({ size: files.get(filePath) }),
        deletePath: async ({ targetPath }: { targetPath: string }) => void files.delete(targetPath)
      }
    },
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => true
  })
  useAppStore.setState({
    repos: [repo('here', 'local'), repo('there', SERVER)],
    worktreesByRepo: {
      here: ['/main', '/other'].map((path) =>
        makeWorktree({ id: `here::${path}`, repoId: 'here', path, hostId: 'local' })
      ),
      there: [makeWorktree({ id: 'there::/srv', repoId: 'there', path: '/srv', hostId: SERVER })]
    },
    runtimeEnvironments: [runtimeEnvironment('server', 'r1', 1)],
    runtimeEnvironmentCatalogHydrated: true,
    activeWorktreeId: 'here::/main',
    activeWorkspaceExecutionHostId: 'local'
  })
})

afterEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: false })
  vi.unstubAllGlobals()
})

it('opens recovered text in its own workspace, in the active one when that is gone, and on a server once it is connected', async () => {
  useAppStore.setState({
    strandedEditorDrafts: {
      'here::/other': [draft('other')],
      'here::/gone': [draft('gone')],
      'there::/srv': [draft('server', 'server')]
    }
  })
  recoverStrandedEditorDrafts()
  await vi.waitFor(() =>
    expect(Object.keys(useAppStore.getState().strandedEditorDrafts)).toEqual(['there::/srv'])
  )
  expect(recovered()).toEqual({ other: 'here::/other', gone: 'here::/main' })

  useAppStore.setState({
    runtimeStatusByEnvironmentId: new Map([['server', runtimeStatusEntry('r1', true)]])
  })
  await vi.waitFor(() => expect(useAppStore.getState().strandedEditorDrafts).toEqual({}))
  expect(recovered()).toMatchObject({ server: 'there::/srv' })
  expect(created).toEqual(['/other', '/main', '/srv'])
})

const nextRefusal = async (refusals: (() => void)[]): Promise<void> => {
  await vi.waitFor(() => expect(refusals).toHaveLength(1))
  await settle()
  refusals.shift()?.()
  await settle()
}

it('keeps a refused text for another try, and no empty file of the tries', async () => {
  const refusals: (() => void)[] = []
  main.refusals = refusals
  const text = draft('kept')
  recoverStrandedEditorDrafts()
  useAppStore.setState({ strandedEditorDrafts: { 'here::/other': [text] } })
  await nextRefusal(refusals)
  for (const activeWorktreeId of ['here::/other', 'here::/main']) {
    useAppStore.setState({ activeWorktreeId })
    await nextRefusal(refusals)
  }
  expect(created).toHaveLength(3)
  expect(useAppStore.getState().strandedEditorDrafts).toEqual({ 'here::/other': [text] })
  await vi.waitFor(() => expect([...files.keys()]).toEqual([]))
})

it('leaves a refused try its file once something else wrote to it', async () => {
  const refusals: (() => void)[] = []
  main.refusals = refusals
  recoverStrandedEditorDrafts()
  useAppStore.setState({ strandedEditorDrafts: { 'here::/other': [draft('kept')] } })
  await vi.waitFor(() => expect(refusals).toHaveLength(1))
  files.set('/other/recovered-0.ts', 12)
  await nextRefusal(refusals)
  await vi.dynamicImportSettled()
  await settle()
  expect([...files.keys()]).toEqual(['/other/recovered-0.ts'])
})

it('leaves the text to the window that took the workspace, and once it is back opens only what is still saved', async () => {
  const ws = 'there::/srv'
  const ownedBy = (ownerByWorkspace: Record<string, string>) =>
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace }, { hydrated: true })
  const readSaved = (drafts: PersistedOpenFile[]) =>
    useAppStore.getState().hydrateEditorSession(
      {
        ...getDefaultWorkspaceSession(),
        openFilesByWorktree: {
          [ws]: [{ ...draft('', 'server'), dirtyDraftContent: undefined, strandedDrafts: drafts }]
        }
      },
      { replaceWorkspaceKeys: [ws], preserveActiveSelection: true }
    )
  recoverStrandedEditorDrafts()
  useAppStore.setState({ strandedEditorDrafts: { [ws]: [draft('old', 'server')] } })
  ownedBy({ [workspaceIdentityOf(SERVER, ws)]: 'win-2' })
  readSaved([draft('read meanwhile', 'server')])
  useAppStore.setState({
    runtimeStatusByEnvironmentId: new Map([['server', runtimeStatusEntry('r1', true)]])
  })
  await settle()
  expect(created).toEqual([])
  ownedBy({})
  await settle()
  expect(created).toEqual([])

  readSaved([])
  expect(useAppStore.getState().strandedEditorDrafts).toEqual({})

  readSaved([draft('still saved', 'server')])
  await vi.waitFor(() => expect(useAppStore.getState().strandedEditorDrafts).toEqual({}))
  expect(recovered()).toMatchObject({ 'still saved': ws })
  expect(created).toEqual(['/srv'])
})
