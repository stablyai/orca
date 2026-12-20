import { expect, it, onTestFinished, vi } from 'vitest'
import { getDiskBaselineSignature } from '../../../../../shared/file-write/disk-baseline-signature'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'
import { runtimeOwnedRepoState } from '@/store/repos/repo.test-fixture'
import { attachEditorBufferIdentityEvents } from '@/store/slices/editor/buffers/editor-buffer-identity-events'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import { __clearSelfWriteRegistryForTests } from '../external-changes/editor-self-write-registry'
import { attachEditorAutosaveController } from './editor-autosave-controller'
import {
  stubGuardedDisk,
  type GuardedWriteArgs
} from '../save/queue/editor-save-guarded-disk-fixture'

async function dirtyRemoteFile(mode: 'edit' | 'diff' | 'shared-edit') {
  vi.useFakeTimers()
  const nested = mode === 'shared-edit'
  const filePath = nested ? '/repo/nested/file.ts' : '/repo/file.ts'
  const disk = stubGuardedDisk({ [filePath]: 'original' })
  const host = publicRuntimeEnvironment({
    id: 'server',
    hostKeyFingerprint: 'host',
    pairingRevision: 1
  })
  const current = { ...host, pairingRevision: 2 }
  const worktree = makeWorktree({
    id: 'wt-1',
    repoId: 'repo',
    hostId: 'runtime:server',
    path: '/repo'
  })
  const nestedWorktree = makeWorktree({
    id: 'wt-nested',
    repoId: 'nested',
    hostId: 'runtime:server',
    path: '/repo/nested'
  })
  const worktreeRoots = new Map([
    [toRuntimeWorktreeSelector(worktree.id), worktree.path],
    [toRuntimeWorktreeSelector(nestedWorktree.id), nestedWorktree.path]
  ])
  Object.assign(window.api, {
    runtimeEnvironments: {
      async call({
        method,
        params,
        expectedEnvironmentPairingRevision
      }: {
        method: string
        params?: Omit<GuardedWriteArgs, 'filePath'> & { worktree: string; relativePath: string }
        expectedEnvironmentPairingRevision?: number
      }) {
        if (expectedEnvironmentPairingRevision !== current.pairingRevision) {
          return {
            ok: false,
            error: {
              code: 'runtime_environment_changed',
              message: 'Runtime environment pairing changed; refresh and try again'
            }
          }
        }
        if (method === 'status.get') {
          return createCompatibleRuntimeStatusResponse()
        }
        if (method !== 'files.writeIfUnchanged' || !params) {
          throw new Error(method)
        }
        const root = worktreeRoots.get(params.worktree)
        if (!root) {
          throw new Error(`Unknown worktree selector: ${params.worktree}`)
        }
        return {
          ok: true,
          result: await disk.writeFile({
            ...params,
            filePath: `${root}/${params.relativePath}`
          })
        }
      }
    }
  })
  const store = createTestStore()
  const parentRepo = runtimeOwnedRepoState(host.id, worktree.repoId, worktree.path).repos!
  const nestedRepo = runtimeOwnedRepoState(
    host.id,
    nestedWorktree.repoId,
    nestedWorktree.path
  ).repos!
  store.setState({
    repos: nested ? [...parentRepo, ...nestedRepo] : parentRepo,
    worktreesByRepo: nested ? { repo: [worktree], nested: [nestedWorktree] } : { repo: [worktree] },
    settings: {
      ...getDefaultSettings('/home/test'),
      editorAutoSave: true,
      editorAutoSaveDelayMs: 1000
    }
  })
  const { setRuntimeEnvironments, openFile, setEditorDraft, markFileDirty } = store.getState()
  setRuntimeEnvironments([host])
  if (mode === 'diff') {
    store.getState().openDiff(worktree.id, filePath, 'file.ts', 'typescript', false, {
      runtimeEnvironmentId: host.id
    })
  } else {
    await openFile({
      filePath,
      relativePath: nested ? 'nested/file.ts' : 'file.ts',
      worktreeId: worktree.id,
      runtimeEnvironmentId: host.id,
      language: 'typescript',
      mode: 'edit'
    })
    if (nested) {
      await openFile({
        filePath,
        relativePath: 'file.ts',
        worktreeId: nestedWorktree.id,
        runtimeEnvironmentId: host.id,
        language: 'typescript',
        mode: 'edit'
      })
    }
  }
  const file = store.getState().openFiles[0]
  store.getState().setLastKnownDiskSignature(file.id, getDiskBaselineSignature('original'))
  const detachIdentity = attachEditorBufferIdentityEvents(store.getState)
  const detachAutosave = attachEditorAutosaveController(store)
  onTestFinished(() => {
    detachAutosave()
    detachIdentity()
    replaceRuntimeEnvironmentRevisions([])
    vi.useRealTimers()
    vi.unstubAllGlobals()
    __clearSelfWriteRegistryForTests()
  })
  setEditorDraft(file.id, 'edited')
  markFileDirty(file.id, true)
  return {
    content: () => disk.files.get(filePath),
    dirty: () => store.getState().openFiles[0].isDirty,
    refresh: () => setRuntimeEnvironments([current]),
    closeFirst: () => store.getState().closeFile(file.id)
  }
}

it.each(['edit', 'diff'] as const)(
  'replaces the pending %s autosave when the same host re-pairs',
  async (mode) => {
    const file = await dirtyRemoteFile(mode)
    file.refresh()
    await vi.runAllTimersAsync()
    expect(file.content()).toBe('edited')
    expect(file.dirty()).toBe(false)
  }
)

it('saves the unchanged draft when the same host re-pairs after refusing the old save', async () => {
  const file = await dirtyRemoteFile('edit')
  await vi.runAllTimersAsync()
  expect(file.content()).toBe('original')
  expect(file.dirty()).toBe(true)
  file.refresh()
  await vi.runAllTimersAsync()
  expect(file.content()).toBe('edited')
  expect(file.dirty()).toBe(false)
})

it('saves through a surviving shared view when the first view closes before deferred capture', async () => {
  const file = await dirtyRemoteFile('shared-edit')
  file.refresh()
  file.closeFirst()
  await vi.runAllTimersAsync()
  expect(file.content()).toBe('edited')
  expect(file.dirty()).toBe(false)
})
