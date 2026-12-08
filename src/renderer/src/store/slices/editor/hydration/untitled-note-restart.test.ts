// @vitest-environment happy-dom

import type * as RuntimeRpcCallModule from '@/runtime/rpc/calls/runtime-rpc-call'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import type { OpenFile } from '../types/open-file'
import { parseWorkspaceSessionSalvaging } from '../../../../../../shared/workspace-session/workspace-session-salvage'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../../shared/workspace-layout/layout-owner-switch'
import { loadWorkspaceLayout } from '../../../../../../shared/workspace-layout/persistence/workspace-layout-load'
import { nameBasedLoadContext } from '../../../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import { saveWorkspaceLayout } from '../../../../../../shared/workspace-layout/persistence/workspace-layout-save'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import { layoutApplyTestTransport } from '@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture'
import {
  drawTabsFromMain,
  type TabsDrawnFromMain
} from '../../tabs/tabs-drawn-from-main.test-fixture'
import { buildWorkspaceSessionPayload } from '../../../../lib/workspace/persistence/workspace-session'
import { shouldDeleteUntouchedUntitledFile } from '../tabs/untitled-file-cleanup'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeRpcClientWithLayoutApply({
    ...(await importOriginal<typeof RuntimeRpcCallModule>()),
    callRuntimeRpc: vi.fn().mockResolvedValue({ ok: true })
  })
)
vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeLayoutClientWithTestFrames(await importOriginal())
)

const WORKTREE_ID = 'repo::/repo'

function restart(file: OpenFile): OpenFile | undefined {
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.setState(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a partial catalog with only the fields hydration validity reads.
    {
      repos: [{ id: 'repo', path: '/repo', kind: 'git', executionHostId: 'local' }],
      worktreesByRepo: {
        repo: [{ id: WORKTREE_ID, repoId: 'repo', path: '/repo', hostId: 'local', branch: '' }]
      },
      detectedWorktreesByRepo: {},
      folderWorkspaces: [],
      openFiles: [file]
    } as unknown as Partial<AppState>
  )
  const saved = buildWorkspaceSessionPayload(useAppStore.getState())
  const parsed = parseWorkspaceSessionSalvaging(JSON.parse(JSON.stringify(saved)))
  if (!parsed.ok) {
    throw new Error(parsed.error)
  }
  useAppStore.setState({ openFiles: [] })
  useAppStore.getState().hydrateEditorSession(parsed.value)
  return useAppStore.getState().openFiles.find((f) => f.filePath === file.filePath)
}

const untitled: OpenFile = {
  id: '/repo/untitled.md',
  filePath: '/repo/untitled.md',
  relativePath: 'untitled.md',
  worktreeId: WORKTREE_ID,
  language: 'markdown',
  mode: 'edit',
  isDirty: false,
  isUntitled: true
}

describe('an untitled note across a restart', () => {
  it('stays untitled, so close still deletes the empty placeholder and save asks for a name', () => {
    const restored = restart(untitled)

    expect(restored?.isUntitled).toBe(true)
    expect(shouldDeleteUntouchedUntitledFile(restored, false)).toBe(true)
  })

  it('keeps a note created with content from being deleted on close', () => {
    const restored = restart({ ...untitled, deleteUntouchedOnClose: false })

    expect(restored?.isUntitled).toBe(true)
    expect(restored?.deleteUntouchedOnClose).toBe(false)
    expect(shouldDeleteUntouchedUntitledFile(restored, false)).toBe(false)
  })

  it('stays named after Keep name clears the flag', () => {
    useAppStore.setState({ openFiles: [{ ...untitled, deleteUntouchedOnClose: false }] })
    useAppStore.getState().clearUntitled(untitled.id)
    const restored = restart(useAppStore.getState().openFiles[0]!)

    expect(restored?.isUntitled).toBeUndefined()
    expect(restored?.deleteUntouchedOnClose).toBeUndefined()
  })

  it('leaves an ordinary file ordinary, as a session saved before the flags existed loads', () => {
    const restored = restart({ ...untitled, isUntitled: undefined })

    expect(restored).toBeDefined()
    expect(restored?.isUntitled).toBeUndefined()
    expect(shouldDeleteUntouchedUntitledFile(restored, false)).toBe(false)
  })
})

describe.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)('main-owned layout untitled note round trip', () => {
  let main: TabsDrawnFromMain | undefined
  afterEach(() => {
    main?.close()
    main = undefined
  })

  function seedCatalog(): void {
    useAppStore.setState(useAppStore.getInitialState(), true)
    useAppStore.setState(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a partial catalog with only the fields hydration validity reads.
      {
        repos: [{ id: 'repo', path: '/repo', kind: 'git', executionHostId: 'local' }],
        worktreesByRepo: {
          repo: [{ id: WORKTREE_ID, repoId: 'repo', path: '/repo', hostId: 'local', branch: '' }]
        },
        detectedWorktreesByRepo: {},
        folderWorkspaces: []
      } as unknown as Partial<AppState>
    )
  }

  it('saves untitled flags through main’s layout model and clears them on Keep name', async () => {
    seedCatalog()
    main = await drawTabsFromMain(useAppStore)

    useAppStore.getState().openFile({
      filePath: untitled.filePath,
      relativePath: untitled.relativePath,
      worktreeId: WORKTREE_ID,
      language: 'markdown',
      mode: 'edit',
      isUntitled: true,
      deleteUntouchedOnClose: false
    })
    await main.settle()

    const savedBeforeClear = saveWorkspaceLayout({
      ...loadWorkspaceLayout(
        LOCAL_EXECUTION_HOST_ID,
        buildWorkspaceSessionPayload(useAppStore.getState()),
        nameBasedLoadContext()
      ),
      layout: layoutApplyTestTransport.mainModel!
    })
    const parsedBefore = parseWorkspaceSessionSalvaging(
      JSON.parse(JSON.stringify(savedBeforeClear))
    )
    expect(parsedBefore.ok).toBe(true)
    if (!parsedBefore.ok) {
      return
    }
    expect(parsedBefore.value.openFilesByWorktree?.[WORKTREE_ID]?.[0]).toMatchObject({
      isUntitled: true,
      deleteUntouchedOnClose: false
    })

    const openId = useAppStore
      .getState()
      .openFiles.find((f) => f.filePath === untitled.filePath)!.id
    useAppStore.getState().clearUntitled(openId)
    await main.settle()

    expect(layoutApplyTestTransport.sentOfType('clearEditorFileUntitled')).toEqual([
      { type: 'clearEditorFileUntitled', workspace: WORKTREE_ID, fileId: openId }
    ])
    const savedAfterClear = saveWorkspaceLayout({
      ...loadWorkspaceLayout(
        LOCAL_EXECUTION_HOST_ID,
        buildWorkspaceSessionPayload(useAppStore.getState()),
        nameBasedLoadContext()
      ),
      layout: layoutApplyTestTransport.mainModel!
    })
    const parsedAfter = parseWorkspaceSessionSalvaging(JSON.parse(JSON.stringify(savedAfterClear)))
    expect(parsedAfter.ok).toBe(true)
    if (!parsedAfter.ok) {
      return
    }
    main.close()
    main = undefined

    useAppStore.setState({ openFiles: [] })
    useAppStore.getState().hydrateEditorSession(parsedAfter.value)
    const restored = useAppStore.getState().openFiles.find((f) => f.filePath === untitled.filePath)
    expect(restored?.isUntitled).toBeUndefined()
    expect(restored?.deleteUntouchedOnClose).toBeUndefined()
  })
})
