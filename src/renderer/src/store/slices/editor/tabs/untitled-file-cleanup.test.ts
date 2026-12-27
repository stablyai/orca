import { afterEach, expect, it, vi } from 'vitest'
import {
  installRuntimeFileClientEnvironment,
  runtimeEnvironmentCall
} from '@/runtime/files/runtime-file-client-test-harness'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { createEditorStore } from '../editor-slice-test-harness'
import { deleteUntouchedUntitledFile } from './untitled-file-cleanup'

installRuntimeFileClientEnvironment()
afterEach(() => {
  replaceRuntimeEnvironmentRevisions([])
  vi.unstubAllGlobals()
})

it.each(['unchanged', 'replaced'])(
  'cleans up only the machine owning the placeholder before the mutation import (%s)',
  async (pairing) => {
    const host = { id: 'server', createdAt: 1, pairingRevision: 7 }
    replaceRuntimeEnvironmentRevisions([host])
    const store = createEditorStore()
    const requests: [string, number | undefined][] = []
    runtimeEnvironmentCall.mockImplementation(({ method, expectedEnvironmentPairingRevision }) => {
      requests.push([method, expectedEnvironmentPairingRevision])
      return { ok: true, result: { size: 0 } }
    })

    deleteUntouchedUntitledFile(store.getState, {
      id: '/repo/untitled.md',
      filePath: '/repo/untitled.md',
      relativePath: 'untitled.md',
      worktreeId: 'wt-1',
      runtimeEnvironmentId: host.id,
      language: 'markdown',
      mode: 'edit',
      isDirty: false,
      isUntitled: true
    })
    if (pairing === 'replaced') {
      replaceRuntimeEnvironmentRevisions([{ ...host, pairingRevision: 8 }], {
        retired: [host.id],
        sameHost: []
      })
    }
    await vi.dynamicImportSettled()
    expect(requests).toEqual(
      pairing === 'unchanged'
        ? [
            ['files.stat', 7],
            ['files.delete', 7]
          ]
        : []
    )
  }
)
