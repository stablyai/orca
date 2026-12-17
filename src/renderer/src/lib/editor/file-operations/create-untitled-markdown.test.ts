import { afterEach, expect, it, vi } from 'vitest'
import {
  installRuntimeFileClientEnvironment,
  runtimeEnvironmentCall,
  runtimeEnvironmentTransportCall
} from '@/runtime/files/runtime-file-client-test-harness'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { createEditorStore } from '@/store/slices/editor/editor-slice-test-harness'
import { deleteUntouchedUntitledFile } from '@/store/slices/editor/tabs/untitled-file-cleanup'
import { createUntitledMarkdownFile } from './create-untitled-markdown'

installRuntimeFileClientEnvironment()

const host = { id: 'server', createdAt: 1, pairingRevision: 7 }
const target = { kind: 'environment', environmentId: 'relayed-wsl:server:wsl%3AUbuntu' } as const

afterEach(() => {
  vi.doUnmock('@/runtime/files/reads/runtime-file-read-client')
  replaceRuntimeEnvironmentRevisions([])
  vi.unstubAllGlobals()
})

it('leaves another writer’s content intact when the disk reader cannot load', async () => {
  replaceRuntimeEnvironmentRevisions([host])
  let disk: string | undefined
  runtimeEnvironmentCall.mockImplementation(({ method }) => {
    if (method === 'files.stat') {
      throw new Error('ENOENT')
    }
    if (method === 'files.createFile') {
      disk = ''
    } else if (method === 'files.delete') {
      disk = undefined
    } else if (method === 'files.write') {
      disk = 'template'
    }
    return { ok: true, result: {} }
  })
  vi.doMock('@/runtime/files/reads/runtime-file-read-client', () => {
    if (disk === '') {
      disk = 'another writer'
    }
    throw new TypeError('Failed to fetch dynamically imported module')
  })

  await expect(
    createUntitledMarkdownFile('/repo', 'wt-1', undefined, target, {
      newFile: { extension: '.md', content: 'template' }
    })
  ).rejects.toThrow(/disk reader/)
  expect(disk).toBe('another writer')
})

it('keeps a private template path off a re-registered WSL parent after compatibility checks', async () => {
  replaceRuntimeEnvironmentRevisions([host])
  const transport = runtimeEnvironmentTransportCall.getMockImplementation()
  const leaked: unknown[] = []
  runtimeEnvironmentTransportCall.mockImplementation((request) => {
    if (request.method === 'status.get') {
      replaceRuntimeEnvironmentRevisions([host], { retired: [host.id], sameHost: [] })
      return transport?.(request)
    }
    leaked.push(request.params)
    return { ok: true, result: { content: 'template' } }
  })
  const creation = createUntitledMarkdownFile('/repo', 'wt-1', undefined, target, {
    template: {
      id: 'private',
      name: 'Private',
      basename: 'private.md',
      filePath: '/repo/.orca/templates/private.md',
      relativePath: '.orca/templates/private.md',
      templateRelativePath: 'private.md'
    }
  })
  await expect(creation).rejects.toThrow(/pairing changed/)
  expect(leaked).toEqual([])
})

it('does not page the initial disk comparison into a replacement with the same revision', async () => {
  replaceRuntimeEnvironmentRevisions([host])
  let created = false
  const leaked: string[] = []
  runtimeEnvironmentCall.mockImplementation(({ method }) => {
    if (method === 'files.stat' && !created) {
      throw new Error('ENOENT')
    }
    if (method === 'files.createFile') {
      created = true
      return { ok: true, result: {} }
    }
    if (method === 'files.read') {
      return { ok: true, result: { content: 'd', truncated: true } }
    }
    if (method === 'files.stat') {
      replaceRuntimeEnvironmentRevisions([host], { retired: [host.id], sameHost: [] })
      return { ok: true, result: { size: 5, mtime: 1 } }
    }
    leaked.push(method)
    return { ok: true, result: { bytesRead: 5, contentBase64: 'ZHJhZnQ=', eof: true } }
  })

  await expect(
    createUntitledMarkdownFile('/repo', 'wt-1', undefined, target, {
      newFile: { extension: '.md', content: 'draft' }
    })
  ).rejects.toThrow(/pairing changed/)
  expect(leaked).toEqual([])
})

it('leaves a placeholder on a substitute host when an untitled tab closes', async () => {
  const store = createEditorStore()
  store.setState({ activeWorkspaceExecutionHostId: 'runtime:server' })
  replaceRuntimeEnvironmentRevisions([host])
  let disk: string | undefined
  runtimeEnvironmentCall.mockImplementation(({ method }) => {
    if (method === 'files.stat' && disk === undefined) {
      throw new Error('ENOENT')
    }
    if (method === 'files.createFile') {
      disk = ''
    } else if (method === 'files.delete') {
      disk = undefined
    }
    return { ok: true, result: { size: disk?.length } }
  })
  const created = await createUntitledMarkdownFile('/repo', 'wt-1', undefined, {
    kind: 'environment',
    environmentId: 'server'
  })
  const file = { ...created, id: created.filePath, runtimeEnvironmentId: 'server', isDirty: false }
  deleteUntouchedUntitledFile(store.getState, file)
  replaceRuntimeEnvironmentRevisions([host], { retired: [host.id], sameHost: [] })
  await vi.dynamicImportSettled()
  expect(disk).toBe('')

  deleteUntouchedUntitledFile(store.getState, file)
  await vi.dynamicImportSettled()
  expect(disk).toBeUndefined()
})
