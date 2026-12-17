import { afterEach, expect, it, vi } from 'vitest'
import {
  fsCreateFile,
  fsDeletePath,
  fsPathExists,
  fsStat,
  fsWriteFile,
  installRuntimeFileClientEnvironment,
  runtimeEnvironmentCall,
  runtimeEnvironmentTransportCall
} from '@/runtime/files/runtime-file-client-test-harness'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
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

it('creates and seeds a teammate file without a pairing, but still checks its owner', async () => {
  const worktreeId = 'person:home:agent:teammate'
  const view = {
    kind: 'environment',
    environmentId: 'teammate-view:person:home:agent:teammate'
  } as const
  let current = true
  let disk: string | undefined
  runtimeEnvironmentCall.mockImplementation(({ selector, method }) => {
    if (selector !== view.environmentId) {
      throw new Error('Wrong owner')
    }
    if (method === 'files.stat') {
      throw new Error('ENOENT')
    }
    if (method === 'files.createFile') {
      disk = ''
    }
    if (method === 'files.write') {
      disk = 'template'
    }
    return { ok: true, result: { content: disk, isBinary: false } }
  })
  const create = () =>
    createUntitledMarkdownFile('/repo', worktreeId, undefined, view, {
      newFile: { extension: '.md', content: 'template' },
      assertOperationCurrent: () => {
        if (!current) {
          throw new Error('View closed')
        }
      }
    })
  await create()
  expect(disk).toBe('template')
  const pending = create()
  current = false
  await expect(pending).rejects.toThrow('View closed')
})

it.each(['server', 'teammate-view:person:broken'])(
  'rejects an unknown owner %s',
  async (environmentId) => {
    await expect(
      createUntitledMarkdownFile('/repo', 'wt-1', undefined, { kind: 'environment', environmentId })
    ).rejects.toThrow(/pairing changed/)
  }
)

it('reports the surviving placeholder when the initial write runs out of space', async () => {
  let disk: string | undefined
  fsPathExists.mockResolvedValue(false)
  fsCreateFile.mockImplementation(() => {
    disk = ''
  })
  fsWriteFile.mockRejectedValue(
    new Error(
      "Error invoking remote method 'fs:writeFile': Error: Error invoking remote method 'fs:writeFile': Error: ENOSPC"
    )
  )
  fsDeletePath.mockImplementation(() => {
    disk = undefined
  })
  const message = await createUntitledMarkdownFile(
    '/repo',
    'wt-1',
    undefined,
    { kind: 'local' },
    {
      newFile: { extension: '.md', content: 'template' }
    }
  ).catch((error: unknown) => extractIpcErrorMessage(error, ''))
  expect(message).toMatch(/[/]repo[/]untitled[.]md.*ENOSPC/)
  expect(disk).toBe('')
})

it('preserves occupied numbered files and survives a concurrent create beyond the cap', async () => {
  const disk = new Set(['untitled.md'])
  for (let i = 2; i <= 100; i++) {
    disk.add(`untitled-${i}.md`)
  }
  fsPathExists.mockImplementation(({ filePath }: { filePath: string }) =>
    disk.has(filePath.slice('/repo/'.length))
  )
  fsCreateFile.mockImplementation(({ filePath }: { filePath: string }) => {
    const name = filePath.slice('/repo/'.length)
    if (disk.has(name)) {
      throw new Error('EEXIST')
    }
    disk.add(name)
    if (disk.size === 101) {
      throw new Error('EEXIST')
    }
  })
  const file = await createUntitledMarkdownFile('/repo', 'wt-1', undefined, { kind: 'local' })
  expect(file.relativePath).toMatch(/^untitled-.+\.md$/)
  expect(disk.size).toBe(102)
})

const untitled = {
  filePath: '/repo/untitled.md',
  id: '/repo/untitled.md',
  relativePath: 'untitled.md',
  worktreeId: 'wt-1',
  language: 'markdown',
  mode: 'edit',
  isDirty: false,
  isUntitled: true
} as const

it('never permanently deletes a remote file on the strength of an empty stat', async () => {
  const store = createEditorStore()
  store.setState({ activeWorkspaceExecutionHostId: 'runtime:server' })
  replaceRuntimeEnvironmentRevisions([host])
  let disk: string | undefined = 'external edit'
  runtimeEnvironmentCall.mockImplementation(({ method }) => {
    if (method === 'files.delete') {
      disk = undefined
    }
    // The stat predates the external edit.
    return { ok: true, result: { size: 0, isDirectory: false } }
  })
  deleteUntouchedUntitledFile(store.getState, { ...untitled, runtimeEnvironmentId: 'server' })
  await vi.dynamicImportSettled()
  expect(disk).toBe('external edit')
})

it('only trashes untouched local placeholders with a recoverable delete', async () => {
  const store = createEditorStore()
  const wsl = '//wsl.localhost/Ubuntu/repo/untitled.md'
  const files = new Set([wsl, untitled.filePath])
  fsStat.mockResolvedValue({ size: 0, isDirectory: false })
  fsDeletePath.mockImplementation(({ targetPath }: { targetPath: string }) =>
    files.delete(targetPath)
  )
  deleteUntouchedUntitledFile(store.getState, { ...untitled, filePath: wsl })
  deleteUntouchedUntitledFile(store.getState, untitled)
  await vi.dynamicImportSettled()
  expect([...files]).toEqual([wsl])
})
