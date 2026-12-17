import { afterEach, expect, it, vi } from 'vitest'
import type * as ReadClient from '../reads/runtime-file-read-client'
import { replaceRuntimeEnvironmentRevisions } from '../../rpc/environment-revisions/runtime-environment-revision'
import {
  installRuntimeFileClientEnvironment,
  runtimeEnvironmentCall
} from '../runtime-file-client-test-harness'
import { writeRemoteFileIfUnchanged } from './runtime-file-write-disk-precondition'

installRuntimeFileClientEnvironment()

const host = { id: 'server', createdAt: 1 }

function save(environmentId = 'server') {
  return writeRemoteFileIfUnchanged(
    {
      target: { kind: 'environment', environmentId },
      worktreeId: 'wt-1',
      worktreePath: '/repo'
    },
    '/repo/note.md',
    'draft',
    {
      worktree: 'id:wt-1',
      relativePath: 'note.md',
      content: 'draft',
      expectedExecutionHostId: 'local'
    },
    { expectedSignature: 'old' }
  )
}

afterEach(() => {
  vi.doUnmock('../reads/runtime-file-read-client')
  replaceRuntimeEnvironmentRevisions([])
  vi.unstubAllGlobals()
})

it('rejects matching text from a host substituted while the read client loads', async () => {
  replaceRuntimeEnvironmentRevisions([host])
  vi.doMock('../reads/runtime-file-read-client', async (importOriginal) => {
    const client = await importOriginal<typeof ReadClient>()
    replaceRuntimeEnvironmentRevisions([host], { retired: ['server'], sameHost: [] })
    return client
  })
  runtimeEnvironmentCall.mockResolvedValue({ ok: true, result: { content: 'draft' } })

  await expect(save()).rejects.toThrow(/pairing changed/)
})

it('discards a matching read that outlives the pairing that issued it', async () => {
  replaceRuntimeEnvironmentRevisions([host])
  runtimeEnvironmentCall.mockImplementation(() => {
    replaceRuntimeEnvironmentRevisions([{ ...host, pairingRevision: 2 }])
    return { ok: true, result: { content: 'draft' } }
  })

  await expect(save()).rejects.toThrow(/pairing changed/)
  await expect(save()).resolves.toEqual({ ok: true, unchanged: true })
})

it('compares a relayed WSL file on its own host under the parent pairing', async () => {
  const wsl = 'relayed-wsl:server:wsl%3AUbuntu'
  replaceRuntimeEnvironmentRevisions([{ ...host, pairingRevision: 7 }])
  runtimeEnvironmentCall.mockImplementation(({ selector, expectedEnvironmentPairingRevision }) => ({
    ok: true,
    result: {
      content: selector === wsl && expectedEnvironmentPairingRevision === 7 ? 'draft' : 'other'
    }
  }))

  await expect(save(wsl)).resolves.toEqual({ ok: true, unchanged: true })
})

it('does not page a legacy disk comparison into a new registration with the same revision', async () => {
  replaceRuntimeEnvironmentRevisions([host])
  const leaked: unknown[] = []
  runtimeEnvironmentCall.mockImplementation(({ method, params }) => {
    if (method === 'files.read') {
      return { ok: true, result: { content: 'd', truncated: true } }
    }
    if (method === 'files.stat') {
      replaceRuntimeEnvironmentRevisions([host], { retired: [host.id], sameHost: [] })
      return { ok: true, result: { size: 5, mtime: 1 } }
    }
    leaked.push(params)
    return { ok: true, result: { bytesRead: 5, contentBase64: 'ZHJhZnQ=', eof: true } }
  })

  await expect(save('relayed-wsl:server:wsl%3AUbuntu')).rejects.toThrow(/pairing changed/)
  expect(leaked).toEqual([])
})
