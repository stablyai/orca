import { afterEach, expect, it, vi } from 'vitest'
import {
  fsCreateFile,
  fsPathExists,
  fsWriteFile,
  installRuntimeFileClientEnvironment,
  runtimeEnvironmentCall
} from '@/runtime/files/runtime-file-client-test-harness'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import {
  editorSavePrecondition,
  writeEditorSave
} from '@/components/editor/save/queue/editor-save-disk-precondition'
import { shouldDeleteUntouchedUntitledFile } from '@/store/slices/editor/tabs/untitled-file-cleanup'
import { getDiskBaselineSignature } from '../../../../../shared/file-write/disk-baseline-signature'
import { createUntitledMarkdownFile } from './create-untitled-markdown'

installRuntimeFileClientEnvironment()

afterEach(() => {
  replaceRuntimeEnvironmentRevisions([])
  vi.unstubAllGlobals()
})

it('leaves a competing WSL file intact on the first autosave of a deferred draft', async () => {
  const target = { kind: 'environment', environmentId: 'relayed-wsl:server:wsl%3AUbuntu' } as const
  replaceRuntimeEnvironmentRevisions([{ id: 'server', createdAt: 1 }])
  const disk = new Map<string, string>()
  runtimeEnvironmentCall.mockImplementation(({ method, params }) => {
    if (!params || typeof params !== 'object' || !('relativePath' in params)) {
      throw new Error('Missing file path')
    }
    const relativePath = String(params.relativePath)
    if (method === 'files.stat' && !disk.has(relativePath)) {
      throw new Error('ENOENT')
    }
    if (method === 'files.createFile') {
      if (disk.has(relativePath)) {
        throw new Error('EEXIST')
      }
      disk.set(relativePath, '')
    }
    if (method === 'files.write' && 'content' in params) {
      disk.set(relativePath, String(params.content))
    }
    return { ok: true, result: { content: disk.get(relativePath) } }
  })
  const info = await createUntitledMarkdownFile('/repo', 'wt-1', undefined, target)
  expect(disk.size).toBe(0)
  const file = {
    ...info,
    id: info.filePath,
    isDirty: true,
    runtimeEnvironmentId: target.environmentId
  }
  const legacy = { ...file, isDirty: false, deleteUntouchedOnClose: undefined }
  expect(shouldDeleteUntouchedUntitledFile(legacy, false)).toBe(false)
  const write = editorSavePrecondition(file, 'autosave')
  if (write.kind === 'blocked') {
    throw new Error(write.reason)
  }
  disk.set('untitled.md', 'other writer')
  const save = () =>
    writeEditorSave(
      { worktreePath: '/repo', worktreeId: 'wt-1', target },
      file.filePath,
      'draft',
      undefined,
      write
    )
  await expect(save()).resolves.toEqual({ ok: false, diskConflict: 'changed' })
  expect(disk.get('untitled.md')).toBe('other writer')
  disk.clear()
  await expect(save()).resolves.toMatchObject({ ok: true })
  expect(disk.get('untitled.md')).toBe('draft')
})

it.each([
  ['/repo', 'ssh-1'],
  ['//wsl.localhost/Ubuntu/repo', undefined]
] as const)(
  'keeps a blank draft in memory until the first save in %s',
  async (worktreePath, connectionId) => {
    let disk: string | undefined
    fsPathExists.mockResolvedValue(false)
    fsCreateFile.mockImplementation(() => {
      disk = ''
    })
    fsWriteFile.mockImplementation(({ content }: { content: string }) => {
      disk = content
    })
    const target = { kind: 'local' } as const
    const info = await createUntitledMarkdownFile(worktreePath, 'wt-1', connectionId, target)
    expect(disk).toBeUndefined()
    const file = { ...info, id: info.filePath, isDirty: false }
    expect(shouldDeleteUntouchedUntitledFile(file, false)).toBe(true)
    const write = editorSavePrecondition(file, 'user')
    if (write.kind === 'blocked') {
      throw new Error(write.reason)
    }
    await writeEditorSave(
      { worktreePath, worktreeId: 'wt-1', target, connectionId },
      file.filePath,
      'note',
      undefined,
      write
    )
    expect(disk).toBe('note')
    expect(
      shouldDeleteUntouchedUntitledFile(
        { ...file, lastKnownDiskSignature: getDiskBaselineSignature('') },
        false
      )
    ).toBe(false)
  }
)
