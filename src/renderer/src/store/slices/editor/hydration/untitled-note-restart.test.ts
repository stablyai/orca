// @vitest-environment happy-dom

import type * as RuntimeRpcCallModule from '@/runtime/rpc/calls/runtime-rpc-call'
import { describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import type { OpenFile } from '../types/open-file'
import { parseWorkspaceSessionSalvaging } from '../../../../../../shared/workspace-session/workspace-session-salvage'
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
  isUntitled: true,
  newlyCreatedUntitled: true
}

describe('an untitled note across a restart', () => {
  it('stays untitled, so close still deletes the empty placeholder and save asks for a name', () => {
    const restored = restart(untitled)

    expect(restored?.isUntitled).toBe(true)
    expect(restored?.newlyCreatedUntitled).toBeUndefined()
    expect(shouldDeleteUntouchedUntitledFile(restored, false)).toBe(true)
  })

  it('keeps a note created with content from being deleted on close', () => {
    const restored = restart({ ...untitled, deleteUntouchedOnClose: false })

    expect(restored?.isUntitled).toBe(true)
    expect(restored?.deleteUntouchedOnClose).toBe(false)
    expect(shouldDeleteUntouchedUntitledFile(restored, false)).toBe(false)
  })
})
