import { afterEach, expect, it, vi } from 'vitest'
import {
  installRuntimeFileClientEnvironment,
  runtimeEnvironmentCall,
  runtimeEnvironmentTransportCall
} from '@/runtime/files/runtime-file-client-test-harness'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { subscribeMarkdownTemplatePicker } from '../markdown/documents/markdown-template-picker-request'
import {
  createUntitledMarkdownFile,
  createUntitledMarkdownFileWithTemplateSelection
} from './create-untitled-markdown'

installRuntimeFileClientEnvironment()

afterEach(() => {
  vi.doUnmock('./untitled-markdown-creation')
  replaceRuntimeEnvironmentRevisions([])
  vi.unstubAllGlobals()
})

it('keeps memory-only Reopen edits when a concurrent New File exhausts the same import', async () => {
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

  const reopen = createUntitledMarkdownFile(
    '/repo',
    'wt-1',
    undefined,
    { kind: 'local' },
    {
      recoveredDocument: { originalPath: '/removed/notes.md', content: edits }
    }
  )
  const newFile = createUntitledMarkdownFile('/repo', 'wt-1', undefined, { kind: 'local' })
  const results = await Promise.allSettled([reopen, newFile])
  expect(results.map((result) => result.status)).toEqual(['rejected', 'rejected'])
  expect(edits).toBe('unsaved text')
})

it.each(['files.stat', 'files.readDir'])(
  'rejects templates when main has already replaced the WSL parent at %s',
  async (replaceAt) => {
    const wsl = 'relayed-wsl:server:wsl%3AUbuntu'
    replaceRuntimeEnvironmentRevisions([{ id: 'server', createdAt: 1, pairingRevision: 7 }])
    const listed: string[] = []
    const unsubscribe = subscribeMarkdownTemplatePicker(({ templates, resolve }) => {
      listed.push(...templates.map((template) => template.name))
      resolve({ type: 'cancel' })
    })
    runtimeEnvironmentCall.mockImplementation(
      ({ method, selector, expectedEnvironmentPairingRevision }) => {
        if (selector === wsl && method === replaceAt && expectedEnvironmentPairingRevision === 7) {
          throw new Error('Runtime environment pairing changed')
        }
        return { ok: true, result: method === 'files.readDir' ? [{ name: 'private.md' }] : {} }
      }
    )
    try {
      await expect(
        createUntitledMarkdownFileWithTemplateSelection('/repo', 'wt-1', undefined, {
          kind: 'environment',
          environmentId: wsl
        })
      ).rejects.toThrow(/pairing changed/)
      expect(listed).toEqual([])
    } finally {
      unsubscribe()
    }
  }
)

it.each(['status.get', 'files.saveBegin', 'files.saveChunk'])(
  'keeps a staged WSL Reopen on the original registration when replaced at %s',
  async (replaceAt) => {
    const host = { id: 'server', createdAt: 1, pairingRevision: 7 }
    replaceRuntimeEnvironmentRevisions([host])
    const transport = runtimeEnvironmentTransportCall.getMockImplementation()
    let created = false
    let replaced = false
    const leaked: string[] = []
    runtimeEnvironmentTransportCall.mockImplementation((request) => {
      const { method, expectedEnvironmentPairingRevision } = request
      if (!created) {
        if (method === 'files.stat') {
          throw new Error('ENOENT')
        }
        if (method !== 'files.createFile') {
          return transport?.(request)
        }
        created = true
        return { ok: true, result: {} }
      }
      if (
        method.startsWith('files.save') &&
        (replaced || expectedEnvironmentPairingRevision !== 7)
      ) {
        leaked.push(method)
      }
      if (method === replaceAt && !replaced) {
        replaced = true
        replaceRuntimeEnvironmentRevisions([host], { retired: [host.id], sameHost: [] })
      }
      return {
        ok: true,
        result:
          method === 'status.get'
            ? {
                runtimeId: 'remote-runtime',
                capabilities: ['files.mutation-ownership.v1', 'files.write.staged.v1']
              }
            : { saveId: 'original-save' }
      }
    })

    const creation = createUntitledMarkdownFile(
      '/repo',
      'wt-1',
      undefined,
      { kind: 'environment', environmentId: 'relayed-wsl:server:wsl%3AUbuntu' },
      { recoveredDocument: { originalPath: '/removed/notes.md', content: 'x'.repeat(800 * 1024) } }
    )
    await expect(creation).rejects.toThrow(/pairing changed/)
    expect(replaced).toBe(true)
    expect(leaked).toEqual([])
  }
)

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

it('keeps a private template path off a re-registered WSL parent after compatibility checks', async () => {
  const host = { id: 'server', createdAt: 1, pairingRevision: 7 }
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
  const creation = createUntitledMarkdownFile(
    '/repo',
    'wt-1',
    undefined,
    { kind: 'environment', environmentId: 'relayed-wsl:server:wsl%3AUbuntu' },
    {
      template: {
        id: 'private',
        name: 'Private',
        basename: 'private.md',
        filePath: '/repo/.orca/templates/private.md',
        relativePath: '.orca/templates/private.md',
        templateRelativePath: 'private.md'
      }
    }
  )
  await expect(creation).rejects.toThrow(/pairing changed/)
  expect(leaked).toEqual([])
})
