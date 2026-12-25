import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { RuntimeFileMutations } from '../../../../../../main/runtime/files/file-mutations'
import { getDefaultWorkspaceSession } from '../../../../../../shared/orca-profiles/constants'
import { getDiskBaselineSignature } from '../../../../../../shared/file-write/disk-baseline-signature'
import { FILE_WRITE_IF_UNCHANGED_METHOD } from '../../../../../../shared/file-write/file-write-disk-precondition'
import { FileWriteIfUnchanged } from '../../../../../../shared/rpc-contract/filesystem/files-mutation-params'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { buildHydratedEditorSessionState } from '@/store/slices/editor/hydration/hydrated-editor-session-state'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { requestEditorFileSave } from '../../autosave/editor-autosave'
import { attachEditorAutosaveController } from '../../autosave/editor-autosave-controller'
import {
  createEditorStore,
  stubEditorWindowWithDisk
} from '../../autosave/editor-autosave-controller-test-fixture'

const storeRef = vi.hoisted((): { current: ReturnType<typeof createEditorStore> | null } => ({
  current: null
}))
vi.mock('@/store/index', () => ({ useAppStore: { getState: () => storeRef.current?.getState() } }))
vi.mock('../../../../../../main/runtime/files/chat-scratch-file-root', () => ({
  resolveRuntimeAuthorizedPath: async (path: string) => path
}))

const dir = mkdtempSync(join(tmpdir(), 'orca-moved-text-save-'))
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
  vi.unstubAllGlobals()
})

it("refuses to save a moved text over the server's newer file", async () => {
  const path = join(dir, 'a.txt')
  const worktreeId = `repo::${dir}`
  writeFileSync(path, 'SERVER-TEXT')
  const server = new RuntimeFileMutations({
    requireStore: vi.fn(),
    resolveRuntimeFileTarget: vi
      .fn()
      .mockResolvedValue({ worktree: { path: dir }, executionHostId: 'local' })
  })
  stubEditorWindowWithDisk()
  const called: string[] = []
  const call = async (sent: { method: string; params: unknown }) => {
    called.push(sent.method)
    const status = createCompatibleRuntimeStatusResponse('r1')
    if (sent.method !== FILE_WRITE_IF_UNCHANGED_METHOD) {
      return status
    }
    const write = FileWriteIfUnchanged.parse(sent.params)
    const result = await server.writeFileExplorerFile(
      write.worktree,
      write.relativePath,
      write.content,
      write.expectedSshConnectionGeneration,
      write.expectedSshTargetId,
      write.expectedExecutionHostId,
      write.diskPrecondition
    )
    return { ...status, result }
  }
  Object.assign(window.api, { runtimeEnvironments: { call } })
  const store = createEditorStore()
  storeRef.current = store
  store.setState({
    worktreesByRepo: {
      repo: [makeWorktree({ id: worktreeId, repoId: 'repo', path: dir, hostId: 'runtime:env-1' })]
    },
    ...buildHydratedEditorSessionState(
      {
        ...getDefaultWorkspaceSession(),
        openFilesByWorktree: {
          [worktreeId]: [
            {
              filePath: path,
              relativePath: 'a.txt',
              worktreeId,
              language: 'plaintext',
              runtimeEnvironmentId: 'env-1',
              dirtyDraftContent: 'MOVED-TEXT',
              lastKnownDiskSignature: getDiskBaselineSignature('before the move')
            }
          ]
        }
      },
      new Set([worktreeId]),
      worktreeId
    ).state
  })
  const [file] = store.getState().openFiles

  const detach = attachEditorAutosaveController(store)
  try {
    await expect(requestEditorFileSave({ fileId: file!.id })).rejects.toThrow(/changed on disk/)
  } finally {
    detach()
  }

  expect(called).toContain(FILE_WRITE_IF_UNCHANGED_METHOD)
  expect(readFileSync(path, 'utf8')).toBe('SERVER-TEXT')
  expect(store.getState().openFiles[0]).toMatchObject({
    isDirty: true,
    externalMutation: 'changed'
  })
  expect(store.getState().editorDrafts[file!.id]).toBe('MOVED-TEXT')
})
