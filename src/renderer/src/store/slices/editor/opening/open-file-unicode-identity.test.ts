import { link, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestStore, seedStore } from '@/store/testing/app-store-test-fixture'
import { statWithLocalFileIdentity } from '../../../../../../main/filesystem/local-file-io/local-file-identity-stat'
import { makeWorktree } from '../../worktrees/worktree.test-fixture'

const worktreeId = 'local-files'
const composedName = 'Caf\u00e9.md'
const decomposedName = 'Cafe\u0301.md'

let root: string
let store: ReturnType<typeof createTestStore>
const stats = vi.fn(({ filePath }: { filePath: string }) => statWithLocalFileIdentity(filePath))

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-editor-identity-'))
  store = createTestStore()
  seedStore(store, {
    activeWorktreeId: worktreeId,
    worktreesByRepo: {
      'repo-1': [makeWorktree({ id: worktreeId, repoId: 'repo-1', path: root, hostId: 'local' })]
    }
  })
  stats.mockClear()
  vi.stubGlobal('navigator', { userAgent: 'Macintosh' })
  vi.stubGlobal('window', {
    api: { fs: { stat: stats } }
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
  it.each([
    [decomposedName, composedName],
    [composedName, decomposedName]
  ])('reuses the existing editor and its draft for %s opened as %s', async (first, second) => {
    const decomposed = join(root, decomposedName)
    const composed = join(root, composedName)
    await writeFile(decomposed, 'original')
    // Byte-exact volumes need a second directory entry to model normalization-insensitive lookup.
    const existing = await stat(composed).catch(() => undefined)
    if (!existing) {
      await link(decomposed, composed)
    }
    const firstPath = join(root, first)
    const secondPath = join(root, second)
    const id = await open(firstPath)
    store.getState().setEditorDraft(id, 'unsaved')

    expect(await open(secondPath)).toBe(id)
    expect(store.getState().openFiles.map((file) => file.filePath)).toEqual([firstPath])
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

  it('keeps both editor paths if the identity probe fails', async () => {
    const decomposed = join(root, decomposedName)
    const composed = join(root, composedName)
    const saved = await open(decomposed)
    store.getState().setEditorDraft(saved, 'unsaved')

    expect(await open(composed)).not.toBe(saved)
    expect(store.getState().openFiles.map((file) => file.filePath)).toEqual([decomposed, composed])
    expect(store.getState().editorDrafts[saved]).toBe('unsaved')
  })
})
