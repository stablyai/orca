import { afterEach, expect, it, vi } from 'vitest'
import {
  installRuntimeFileClientEnvironment,
  runtimeEnvironmentCall,
  runtimeEnvironmentTransportCall
} from '@/runtime/files/runtime-file-client-test-harness'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { createUntitledMarkdownFile } from './create-untitled-markdown'

installRuntimeFileClientEnvironment()

afterEach(() => {
  vi.doUnmock('./untitled-markdown-creation')
  replaceRuntimeEnvironmentRevisions([])
  vi.unstubAllGlobals()
})

it('keeps memory-only Reopen edits through an exhausted creation import', async () => {
  let edits: string | undefined = 'unsaved text'
  vi.stubGlobal(
    'window',
    Object.assign(new EventTarget(), {
      sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
      location: {
        reload() {
          edits = undefined
          throw new Error('document unloaded')
        }
      }
    })
  )
  vi.doMock('./untitled-markdown-creation', () => {
    throw new TypeError('Failed to fetch dynamically imported module')
  })

  await expect(
    createUntitledMarkdownFile(
      '/repo',
      'wt-1',
      undefined,
      { kind: 'local' },
      {
        recoveredDocument: { originalPath: '/removed/notes.md', content: edits }
      }
    )
  ).rejects.toThrow()
  expect(edits).toBe('unsaved text')
})

it.each(['create', 'rollback'])(
  'leaves a replacement host untouched during the %s probe',
  async (phase) => {
    const host = { id: 'server', createdAt: 1 }
    replaceRuntimeEnvironmentRevisions([host])
    const transport = runtimeEnvironmentTransportCall.getMockImplementation()
    let swapAtNextProbe = false
    let disk: string | undefined
    let replaced = false
    runtimeEnvironmentTransportCall.mockImplementation((request) => {
      if (request.method === 'status.get' && swapAtNextProbe) {
        swapAtNextProbe = false
        replaced = true
        disk = phase === 'rollback' ? 'another owner' : undefined
        replaceRuntimeEnvironmentRevisions([host], { retired: [host.id], sameHost: [] })
      }
      return transport?.(request)
    })
    runtimeEnvironmentCall.mockImplementation(({ method }) => {
      switch (method) {
        case 'files.stat':
          swapAtNextProbe = phase === 'create'
          throw new Error('ENOENT')
        case 'files.createFile':
          disk = ''
          break
        case 'files.read':
          return { ok: true, result: { content: disk } }
        case 'files.write':
          swapAtNextProbe = phase === 'rollback'
          throw new Error('write refused')
        case 'files.delete':
          disk = undefined
          break
      }
      return { ok: true, result: {} }
    })

    const creation = createUntitledMarkdownFile(
      '/repo',
      'wt-1',
      undefined,
      {
        kind: 'environment',
        environmentId: phase === 'create' ? host.id : 'relayed-wsl:server:wsl%3AUbuntu'
      },
      { newFile: { extension: '.md', content: 'template' } }
    )
    await expect(creation).rejects.toThrow(phase === 'create' ? /pairing changed/ : /write refused/)
    expect(replaced).toBe(true)
    expect(disk).toBe(phase === 'rollback' ? 'another owner' : undefined)
  }
)
