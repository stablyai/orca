import { afterEach, expect, it, vi } from 'vitest'
import {
  installRuntimeFileClientEnvironment,
  runtimeEnvironmentCall
} from '@/runtime/files/runtime-file-client-test-harness'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { createEditorStore } from '../editor-slice-test-harness'
import type { OpenFile } from '../types/open-file'
import { deleteUntouchedUntitledFile } from './untitled-file-cleanup'

installRuntimeFileClientEnvironment()

const host = { id: 'server', createdAt: 1 }
const file: OpenFile = {
  id: '/repo/untitled.md',
  filePath: '/repo/untitled.md',
  relativePath: 'untitled.md',
  worktreeId: 'wt-1',
  runtimeEnvironmentId: 'server',
  language: 'markdown',
  mode: 'edit',
  isDirty: false,
  isUntitled: true
}

afterEach(() => {
  replaceRuntimeEnvironmentRevisions([])
  vi.unstubAllGlobals()
})

it.each(['import', 'stat'])('preserves the file on a host substituted during %s', async (step) => {
  const store = createEditorStore()
  store.setState({ activeWorkspaceExecutionHostId: 'runtime:server' })
  replaceRuntimeEnvironmentRevisions([host])
  let disk: string | undefined = ''
  const replaceHost = (content: string): void => {
    disk = content
    replaceRuntimeEnvironmentRevisions([host], { retired: ['server'], sameHost: [] })
  }
  runtimeEnvironmentCall.mockImplementation(({ method }) => {
    const size = disk?.length
    if (method === 'files.stat' && step === 'stat') {
      replaceHost('saved on B')
    } else if (method === 'files.delete') {
      disk = undefined
    }
    return { ok: true, result: { size } }
  })

  const closing = deleteUntouchedUntitledFile(store.getState, file)
  if (step === 'import') {
    // Even an empty placeholder with the same numeric revision belongs to the new host.
    replaceHost('')
  }
  await closing
  expect(disk).toBe(step === 'import' ? '' : 'saved on B')

  if (step === 'import') {
    await deleteUntouchedUntitledFile(store.getState, file)
    expect(disk).toBeUndefined()
  }
})
