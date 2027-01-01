import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DiffSection } from '@/components/editor/diff/sections/diff-section-types'
import {
  claimCombinedDiffView,
  clearCombinedDiffViewMemory,
  forgetCombinedDiffViewsForWorktrees,
  releaseCombinedDiffView,
  rememberCombinedDiffView,
  renameCombinedDiffViewOwner
} from '@/components/editor/combined-diff/remember-view/combined-diff-view-cache'
import { useAppStore } from '@/store/index'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'

const { callRuntimeRpcMock } = vi.hoisted(() => ({
  callRuntimeRpcMock:
    vi.fn<(target: unknown, method: string, params: unknown) => Promise<{ recorded: boolean }>>()
}))

vi.mock('../rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: callRuntimeRpcMock
}))

import { installUnsavedEditorHostReport } from './unsaved-editor-host-report'

const LOCAL_WT = 'repo-local::/work/local-wt'
const LOCAL_WT_2 = 'repo-local::/work/local-wt-2'
const RENAMED_WT = 'repo-local::/work/local-wt-renamed'
const REMOTE_ENV = 'env-remote-1'
const REMOTE_WT = 'repo-remote::/remote/wt-1'

function makeSection(path: string, overrides: Partial<DiffSection> = {}): DiffSection {
  return {
    key: path,
    path,
    status: 'modified',
    originalContent: 'old\n',
    modifiedContent: 'new\n',
    collapsed: false,
    loading: false,
    dirty: false,
    diffResult: null,
    largeDiffRenderLimit: null,
    ...overrides
  }
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
}

function writeCombinedDiff(
  lease: ReturnType<typeof claimCombinedDiffView>,
  sections: DiffSection[]
): void {
  rememberCombinedDiffView(lease, {
    view: {
      entrySignature: 'sig',
      gitStatusSignature: 'git',
      sections,
      sectionHeights: {},
      loadedIndices: []
    }
  })
}

beforeEach(() => {
  vi.stubGlobal('window', { api: {} })
  callRuntimeRpcMock.mockReset()
  callRuntimeRpcMock.mockResolvedValue({ recorded: true })
  clearCombinedDiffViewMemory()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

afterEach(() => {
  vi.unstubAllGlobals()
  clearCombinedDiffViewMemory()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

describe('installUnsavedEditorHostReport combined-diff draft reporting', () => {
  it('reports combined-diff-only drafts to the local host and clears when saved, renamed, forgotten, or cleared', async () => {
    const dispose = installUnsavedEditorHostReport()
    try {
      expect(callRuntimeRpcMock).not.toHaveBeenCalled()

      const lease = claimCombinedDiffView('view-local', LOCAL_WT)
      writeCombinedDiff(lease, [makeSection('a.ts', { dirty: true })])
      await flushMicrotasks()

      expect(callRuntimeRpcMock).toHaveBeenCalledTimes(1)
      expect(callRuntimeRpcMock).toHaveBeenLastCalledWith(
        { kind: 'local' },
        'workspaceCleanup.reportUnsavedEditors',
        expect.objectContaining({ worktreeIds: [LOCAL_WT] })
      )

      // Additional keystrokes inside the already-dirty workspace must not spam duplicate RPCs.
      writeCombinedDiff(lease, [
        makeSection('a.ts', { dirty: true, modifiedContent: 'more typing\n' })
      ])
      await flushMicrotasks()
      expect(callRuntimeRpcMock).toHaveBeenCalledTimes(1)

      // Closing the tab retains the unsaved combined-diff view, so the host keeps the dirty report.
      releaseCombinedDiffView(lease)
      await flushMicrotasks()
      expect(callRuntimeRpcMock).toHaveBeenCalledTimes(1)

      // Renaming the worktree updates the host report immediately.
      renameCombinedDiffViewOwner(LOCAL_WT, RENAMED_WT)
      await flushMicrotasks()
      expect(callRuntimeRpcMock).toHaveBeenCalledTimes(2)
      expect(callRuntimeRpcMock).toHaveBeenLastCalledWith(
        { kind: 'local' },
        'workspaceCleanup.reportUnsavedEditors',
        expect.objectContaining({ worktreeIds: [RENAMED_WT] })
      )

      // Forgetting the worktree clears the host report.
      forgetCombinedDiffViewsForWorktrees([RENAMED_WT])
      await flushMicrotasks()
      expect(callRuntimeRpcMock).toHaveBeenCalledTimes(3)
      expect(callRuntimeRpcMock).toHaveBeenLastCalledWith(
        { kind: 'local' },
        'workspaceCleanup.reportUnsavedEditors',
        expect.objectContaining({ worktreeIds: [] })
      )

      // Saving a dirty section transitions back to clean and clears the host report.
      const lease2 = claimCombinedDiffView('view-local-2', LOCAL_WT_2)
      writeCombinedDiff(lease2, [makeSection('b.ts', { saveConflict: true })])
      await flushMicrotasks()
      expect(callRuntimeRpcMock).toHaveBeenCalledTimes(4)
      expect(callRuntimeRpcMock).toHaveBeenLastCalledWith(
        { kind: 'local' },
        'workspaceCleanup.reportUnsavedEditors',
        expect.objectContaining({ worktreeIds: [LOCAL_WT_2] })
      )

      writeCombinedDiff(lease2, [makeSection('b.ts', { dirty: false, saveConflict: undefined })])
      await flushMicrotasks()
      expect(callRuntimeRpcMock).toHaveBeenCalledTimes(5)
      expect(callRuntimeRpcMock).toHaveBeenLastCalledWith(
        { kind: 'local' },
        'workspaceCleanup.reportUnsavedEditors',
        expect.objectContaining({ worktreeIds: [] })
      )

      // Clearing memory also clears any dirty combined-diff report.
      writeCombinedDiff(lease2, [makeSection('b.ts', { dirty: true })])
      await flushMicrotasks()
      expect(callRuntimeRpcMock).toHaveBeenCalledTimes(6)

      clearCombinedDiffViewMemory()
      await flushMicrotasks()
      expect(callRuntimeRpcMock).toHaveBeenCalledTimes(7)
      expect(callRuntimeRpcMock).toHaveBeenLastCalledWith(
        { kind: 'local' },
        'workspaceCleanup.reportUnsavedEditors',
        expect.objectContaining({ worktreeIds: [] })
      )
    } finally {
      dispose()
    }
  })

  it('routes combined-diff-only drafts for an environment workspace to its owning environment host', async () => {
    const remoteHostId = toRuntimeExecutionHostId(REMOTE_ENV)
    useAppStore.setState({
      repos: [
        {
          id: 'repo-remote',
          path: '/remote/repo',
          displayName: 'Remote Repo',
          badgeColor: '#000000',
          addedAt: 1,
          executionHostId: remoteHostId
        }
      ],
      worktreesByRepo: {
        'repo-remote': [
          makeWorktree({
            id: REMOTE_WT,
            repoId: 'repo-remote',
            path: '/remote/wt-1'
          })
        ]
      }
    })

    const dispose = installUnsavedEditorHostReport()
    try {
      const lease = claimCombinedDiffView('view-remote', REMOTE_WT)
      writeCombinedDiff(lease, [makeSection('remote.ts', { dirty: true })])
      await flushMicrotasks()

      expect(callRuntimeRpcMock).toHaveBeenCalledTimes(1)
      expect(callRuntimeRpcMock).toHaveBeenCalledWith(
        { kind: 'environment', environmentId: REMOTE_ENV },
        'workspaceCleanup.reportUnsavedEditors',
        expect.objectContaining({ worktreeIds: [REMOTE_WT] })
      )
    } finally {
      dispose()
    }
  })

  it('coalesces combined-diff edits made while a host report is in flight and stops reporting after dispose', async () => {
    let resolveFirst!: (value: { recorded: boolean }) => void
    callRuntimeRpcMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFirst = resolve
        })
    )

    const dispose = installUnsavedEditorHostReport()
    const lease1 = claimCombinedDiffView('view-1', LOCAL_WT)
    const lease2 = claimCombinedDiffView('view-2', LOCAL_WT_2)

    writeCombinedDiff(lease1, [makeSection('a.ts', { dirty: true })])
    expect(callRuntimeRpcMock).toHaveBeenCalledTimes(1)
    expect(callRuntimeRpcMock).toHaveBeenLastCalledWith(
      { kind: 'local' },
      'workspaceCleanup.reportUnsavedEditors',
      expect.objectContaining({ worktreeIds: [LOCAL_WT] })
    )

    // Another workspace becomes dirty while the first report is still in flight.
    writeCombinedDiff(lease2, [makeSection('b.ts', { dirty: true })])
    expect(callRuntimeRpcMock).toHaveBeenCalledTimes(1)

    resolveFirst({ recorded: true })
    await flushMicrotasks()

    expect(callRuntimeRpcMock).toHaveBeenCalledTimes(2)
    expect(callRuntimeRpcMock).toHaveBeenLastCalledWith(
      { kind: 'local' },
      'workspaceCleanup.reportUnsavedEditors',
      expect.objectContaining({ worktreeIds: [LOCAL_WT, LOCAL_WT_2] })
    )

    dispose()
    writeCombinedDiff(lease1, [makeSection('a.ts', { dirty: false })])
    await flushMicrotasks()
    expect(callRuntimeRpcMock).toHaveBeenCalledTimes(2)
  })
})
