import { link, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestStore, seedStore } from '@/store/testing/app-store-test-fixture'
import { makeWorktree } from '../../worktrees/worktree.test-fixture'

const worktreeId = 'local-files'
const composedName = 'Caf\u00e9.md'
const decomposedName = 'Cafe\u0301.md'

let root: string
let store: ReturnType<typeof createTestStore>

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-editor-identity-'))
  store = createTestStore()
  seedStore(store, {
    activeWorktreeId: worktreeId,
    worktreesByRepo: {
      'repo-1': [makeWorktree({ id: worktreeId, repoId: 'repo-1', path: root, hostId: 'local' })]
    }
  })
  vi.stubGlobal('navigator', { userAgent: 'Macintosh' })
  vi.stubGlobal('window', {
    api: {
      fs: {
        stat: async ({ filePath }: { filePath: string }) => {
          const entry = await stat(filePath, { bigint: true })
          return { fileIdentity: `${entry.dev}:${entry.ino}` }
        }
      }
    }
  })
})

afterEach(async () => {
  vi.unstubAllGlobals()
  await rm(root, { recursive: true, force: true })
})

function open(filePath: string) {
  return store.getState().openFile(
    {
      filePath,
      relativePath: basename(filePath),
      worktreeId,
      language: 'markdown',
      mode: 'edit'
    },
    { preview: false }
  )
}

describe('opening Unicode-equivalent local Mac filenames', () => {
  it('reuses the existing editor and its draft for a second spelling of the same file', async () => {
    const decomposed = join(root, decomposedName)
    const composed = join(root, composedName)
    await writeFile(decomposed, 'original')
    // Byte-exact volumes need a second directory entry to model normalization-insensitive lookup.
    const existing = await stat(composed).catch(() => undefined)
    if (!existing) {
      await link(decomposed, composed)
    }
    const id = await open(decomposed)
    store.getState().setEditorDraft(id, 'unsaved')

    expect(await open(composed)).toBe(id)
    expect(store.getState().openFiles.map((file) => file.filePath)).toEqual([decomposed])
    expect(store.getState().editorDrafts[id]).toBe('unsaved')
  })

  it('keeps two files separate when the volume stores both spellings', async ({ skip }) => {
    const decomposed = join(root, decomposedName)
    const composed = join(root, composedName)
    await writeFile(decomposed, 'first')
    if (await stat(composed).catch(() => undefined)) {
      skip('The volume resolves both names to the same file')
    }
    await writeFile(composed, 'second', { flag: 'wx' })

    expect(await open(decomposed)).not.toBe(await open(composed))
    expect(store.getState().openFiles.map((file) => file.filePath)).toEqual([decomposed, composed])
  })
})
