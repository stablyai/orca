import { link, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestStore, seedStore } from '@/store/testing/app-store-test-fixture'
import { statWithLocalFileIdentity } from '../../../../../../main/filesystem/local-file-io/local-file-identity-stat'
import { makeWorktree } from '../../worktrees/worktree.test-fixture'
import type { OpenFileOptions } from '../types/editor-files-slice'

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
  stats.mockReset()
  stats.mockImplementation(({ filePath }) => statWithLocalFileIdentity(filePath))
  vi.stubGlobal('navigator', { userAgent: 'Macintosh' })
  vi.stubGlobal('window', {
    api: { fs: { stat: stats } }
  })
})

afterEach(async () => {
  vi.unstubAllGlobals()
  await rm(root, { recursive: true, force: true })
})

function open(filePath: string, options: OpenFileOptions = { preview: false }) {
  return store.getState().openFile(
    {
      filePath,
      relativePath: basename(filePath),
      worktreeId,
      language: 'markdown',
      mode: 'edit'
    },
    options
  )
}

async function writeAliasPair(name: string) {
  const decomposed = join(root, name.normalize('NFD'))
  const composed = join(root, name.normalize('NFC'))
  await writeFile(decomposed, 'original')
  // Byte-exact volumes need a second directory entry to model normalization-insensitive lookup.
  if (!(await stat(composed).catch(() => undefined))) {
    await link(decomposed, composed)
  }
  return { decomposed, composed }
}

function delayNextIdentity() {
  const ready = Promise.withResolvers<void>()
  stats.mockImplementationOnce(async ({ filePath }) => {
    await ready.promise
    return statWithLocalFileIdentity(filePath)
  })
  return () => ready.resolve()
}

describe('opening Unicode-equivalent local Mac filenames', () => {
  it.each([
    [decomposedName, composedName],
    [composedName, decomposedName]
  ])('reuses the existing editor and its draft for %s opened as %s', async (first, second) => {
    await writeAliasPair(composedName)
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

  it('falls back to literal paths with a stat response from an older host', async () => {
    const { decomposed, composed } = await writeAliasPair(composedName)
    const id = await open(decomposed)
    stats.mockResolvedValueOnce({ size: 8, isDirectory: false, mtime: 0 })
    expect(await open(composed)).not.toBe(id)
    expect(store.getState().openFiles).toHaveLength(2)
  })

  it('keeps the newest permanent open selected when the older lookup completes first', async () => {
    const first = await writeAliasPair(composedName)
    const second = await writeAliasPair('R\u00e9sum\u00e9.md')
    const firstId = await open(first.decomposed)
    const secondId = await open(second.decomposed)
    const anchorId = await open(join(root, 'anchor.md'))
    const releaseFirst = delayNextIdentity()
    const openingFirst = open(first.composed)
    const releaseSecond = delayNextIdentity()
    const openingSecond = open(second.composed)

    releaseFirst()
    expect(await openingFirst).toBe(firstId)
    expect(store.getState().activeFileId).toBe(anchorId)

    releaseSecond()
    expect(await openingSecond).toBe(secondId)
    expect(store.getState().activeFileId).toBe(secondId)
  })

  it('leaves a terminal selected when the editor preview lookup settles', async () => {
    const { decomposed, composed } = await writeAliasPair(composedName)
    const id = await open(decomposed)
    const release = delayNextIdentity()
    const opening = open(composed, { preview: true })

    store.getState().setActiveTabType('terminal', worktreeId)
    expect(store.getState().activeFileIdByWorktree[worktreeId]).toBe(id)
    release()

    expect(await opening).toBeUndefined()
    expect(store.getState().activeTabType).toBe('terminal')
  })

  it('keeps a permanent open after a new selection supersedes its pending preview', async () => {
    const { decomposed, composed } = await writeAliasPair(composedName)
    store.setState({ openFiles: [] })
    const id = await open(decomposed, { preview: true })
    const release = delayNextIdentity()
    const preview = open(composed, { preview: true })
    const permanent = open(composed, { preview: false })
    const latest = await open(join(root, 'later.md'), { preview: true })

    release()
    expect(await preview).toBeUndefined()
    const kept = await permanent
    expect(store.getState().openFiles).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: kept, isDirty: false })])
    )
    expect(store.getState().openFiles.find((file) => file.id === kept)?.isPreview).not.toBe(true)
    expect(store.getState().activeFileId).toBe(latest)
    expect(id).toBe(decomposed)
  })

  it.each([100, 1000])('avoids filesystem probes for %d unrelated open files', async (count) => {
    const { decomposed, composed } = await writeAliasPair(composedName)
    const id = await open(decomposed)
    const original = store.getState().openFiles[0]
    store.setState({
      openFiles: [
        ...Array.from({ length: count }, (_, index) => {
          const relativePath = `other-${index}.md`
          const filePath = join(root, relativePath)
          return { ...original, id: filePath, filePath, relativePath }
        }),
        original
      ]
    })

    await open(join(root, 'unrelated.md'))
    await open(decomposed)
    expect(stats).not.toHaveBeenCalled()
    expect(await open(composed)).toBe(id)
    expect(stats).toHaveBeenCalledTimes(2)
  })
})
