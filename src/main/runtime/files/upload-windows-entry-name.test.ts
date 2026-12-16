import { beforeEach, expect, it, vi } from 'vitest'
import type * as NodeFsPromises from 'node:fs/promises'
import type * as NodePath from 'node:path'
import { RuntimeStagedFileSaves } from './staged-file-save-commands'
import { RuntimeFileMutations } from './file-mutations'
import { StagedFileSaves } from './staged-file-saves'

// Windows path rules on every host; a fake volume so no real entry is ever created.
vi.mock('node:path', async () => {
  const actual = await vi.importActual<typeof NodePath>('node:path')
  return { ...actual.win32, default: actual.win32 }
})

const { entries } = vi.hoisted(() => ({ entries: new Set<string>() }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFsPromises>()
  const entry = async (path: string) => {
    if (!entries.has(path)) {
      throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' })
    }
    return { isDirectory: () => true, isSymbolicLink: () => false }
  }
  return {
    ...actual,
    lstat: vi.fn(entry),
    stat: vi.fn(entry),
    mkdir: vi.fn(async (path: string) => {
      entries.add(path)
    }),
    copyFile: vi.fn(async (_from: string, to: string) => {
      entries.add(to)
    }),
    rm: vi.fn(async (path: string) => {
      entries.delete(path)
    })
  }
})

vi.mock('./chat-scratch-file-root', () => ({
  resolveRuntimeAuthorizedPath: async (path: string) => path
}))

// Untyped mocks: authorization is stubbed above, so the store itself is never read.
const host = {
  requireStore: vi.fn(),
  resolveRuntimeFileTarget: vi
    .fn()
    .mockResolvedValue({ worktree: { path: 'C:\\repo' }, executionHostId: 'local' })
}

beforeEach(() => {
  entries.clear()
  entries.add('C:\\repo')
  entries.add('C:\\repo\\upload.tmp')
})

it('refuses an unusable upload name at begin, before any chunk is staged', async () => {
  const saves = new StagedFileSaves({ stagingDir: () => null })
  const stageBegin = vi.spyOn(saves, 'begin').mockResolvedValue({ saveId: 'save-1' })
  const staged = new RuntimeStagedFileSaves(host, saves)
  const begin = (relativePath: string) =>
    staged.begin(
      'owner',
      { worktree: 'wt', relativePath, totalBytes: 1, expectedExecutionHostId: 'local' },
      'upload'
    )

  for (const name of ['aux.txt', 'notes.', 'README.md:draft']) {
    await expect(begin(name)).rejects.toThrow(
      `'${name}' can't be used as a file or folder name on Windows`
    )
  }
  expect(stageBegin).not.toHaveBeenCalled()
  await expect(begin('notes.md')).resolves.toEqual({ saveId: 'save-1' })
})

it('refuses an unusable name when a desktop upload commits into a Windows folder', async () => {
  const mutations = new RuntimeFileMutations(host)
  const commit = (finalRelativePath: string) =>
    mutations.commitFileExplorerUpload(
      'wt',
      'upload.tmp',
      finalRelativePath,
      undefined,
      undefined,
      'local'
    )

  await expect(commit('aux.txt')).rejects.toThrow(
    "'aux.txt' can't be used as a file or folder name on Windows"
  )
  await expect(commit('com1\\notes.md')).rejects.toThrow(
    "'com1' can't be used as a file or folder name on Windows"
  )
  expect([...entries].sort()).toEqual(['C:\\repo', 'C:\\repo\\upload.tmp'])

  await commit('notes.md')
  expect([...entries].sort()).toEqual(['C:\\repo', 'C:\\repo\\notes.md'])
})
