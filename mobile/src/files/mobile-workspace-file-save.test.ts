import { describe, expect, it } from 'vitest'
import * as z from 'zod'
import { FILE_MUTATION_OWNERSHIP_RUNTIME_CAPABILITY } from '../../../src/shared/file-access/files-runtime-capabilities'
import { createFakeRpcClient } from '../mobile-web-shell/test-support/bridge-host-test-fakes'
import { decodeBase64Bytes, encodeBase64Bytes } from '../transport/encryption/base64-byte-codec'
import type { RpcResponse } from '../transport/rpc/rpc-wire-types'
import { saveMobileWorkspaceFile } from './mobile-workspace-file-save'

const TARGET = { exec: 'local', worktree: 'wt-1' } as const

// Answers like the desktop: folders and commits refuse a taken name, and a commit needs its folder.
function workspaceHost(existing: string[], refuse?: { method: string; message: string }) {
  const files = new Map<string, number[]>(existing.map((path) => [path, []]))
  const folders = new Set<string>()
  const uploads = new Map<string, { path: string; bytes: number[] }>()
  const answer = (method: string, params: unknown): unknown => {
    const p = z.record(z.string(), z.unknown()).parse(params ?? {})
    if (method === refuse?.method) {
      throw new Error(refuse.message)
    }
    switch (method) {
      case 'status.get':
        return { capabilities: [FILE_MUTATION_OWNERSHIP_RUNTIME_CAPABILITY] }
      case 'worktree.show':
        return { worktree: { hostId: 'local' } }
      case 'files.createDir': {
        const path = String(p.relativePath)
        if (folders.has(path)) {
          throw new Error(`A file or folder named '${path}' already exists in this location`)
        }
        folders.add(path)
        return { ok: true }
      }
      case 'files.pathsExist':
        return z
          .array(z.string())
          .parse(p.relativePaths)
          .map((path) => ({ exists: files.has(path) }))
      case 'files.uploadBegin': {
        const path = String(p.relativePath)
        if (files.has(path)) {
          throw new Error(`A file or folder named '${path}' already exists in this location`)
        }
        if (!folders.has(path.slice(0, path.lastIndexOf('/')))) {
          throw new Error('The folder to upload into no longer exists')
        }
        const saveId = `save-${uploads.size}`
        uploads.set(saveId, { path, bytes: [] })
        return { saveId }
      }
      case 'files.saveChunk':
        uploads.get(String(p.saveId))?.bytes.push(...decodeBase64Bytes(String(p.contentBase64)))
        return { ok: true }
      case 'files.uploadCommit': {
        const upload = uploads.get(String(p.saveId))
        if (upload) {
          files.set(upload.path, upload.bytes)
        }
        return { ok: true }
      }
      default:
        return { ok: true }
    }
  }
  const client = {
    ...createFakeRpcClient(),
    sendRequest: async (method: string, params?: unknown): Promise<RpcResponse> => {
      const reply = { id: method, _meta: { runtimeId: 'r' } }
      try {
        return { ...reply, ok: true, result: answer(method, params) }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        return { ...reply, ok: false, error: { code: 'runtime_error', message } }
      }
    }
  }
  return { client, files, folders }
}

function picked(name: string, bytes: number[]) {
  const base64 = encodeBase64Bytes(new Uint8Array(bytes))
  return { name, mime: 'application/pdf', byteLength: bytes.length, base64 }
}

describe('saveMobileWorkspaceFile', () => {
  it('makes the folder once, then names a second file of the same name as a copy', async () => {
    const host = workspaceHost([])
    const save = (bytes: number[]) =>
      saveMobileWorkspaceFile(host.client, TARGET, 'docs', picked('paper.pdf', bytes))

    await expect(save([1, 2])).resolves.toBe('docs/paper.pdf')
    await expect(save([3])).resolves.toBe('docs/paper copy.pdf')
    expect(host.files.get('docs/paper.pdf')).toEqual([1, 2])
    expect(host.files.get('docs/paper copy.pdf')).toEqual([3])
  })

  it('stops with the host reason when the host cannot serve the workspace, instead of guessing a name', async () => {
    const message = 'Remote connection dropped. Click Reconnect on the SSH target before retrying.'
    const host = workspaceHost([], { method: 'files.createDir', message })

    await expect(
      saveMobileWorkspaceFile(host.client, TARGET, 'docs', picked('paper.pdf', [1]))
    ).rejects.toThrow(message)
    expect(host.files.size).toBe(0)
  })

  it('keeps a hostile name inside the folder', async () => {
    const host = workspaceHost([])
    const save = (name: string) =>
      saveMobileWorkspaceFile(host.client, TARGET, 'docs', picked(name, [1]))

    await expect(save('..')).resolves.toBe('docs/shared-file')
    await expect(save('../../.ssh/key')).resolves.toBe('docs/.._.._.ssh_key')
  })
})
