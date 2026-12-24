import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  runtimeEnvironment,
  runtimeStatusEntry,
  settle
} from '@/runtime/workspace-layout/server/testing/server-layout-frames.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { useAppStore } from '@/store/index'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { PersistedOpenFile } from '../../../../../../shared/workspace-session/workspace-session-state-types'
import { recoverStrandedEditorDrafts } from './stranded-editor-draft-recovery'

const created = vi.hoisted((): string[] => [])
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
  main.refusals = null
  vi.stubGlobal('window', {
    api: { session: {} },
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

it('keeps the text for another try when the layout refuses its tab', async () => {
  const refusals: (() => void)[] = []
  main.refusals = refusals
  const text = draft('kept')
  recoverStrandedEditorDrafts()
  useAppStore.setState({ strandedEditorDrafts: { 'here::/other': [text] } })
  await vi.waitFor(() => expect(refusals).toHaveLength(1))
  await settle()
  main.refusals = null
  refusals[0]?.()
  await settle()
  expect(useAppStore.getState().strandedEditorDrafts).toEqual({ 'here::/other': [text] })
})
