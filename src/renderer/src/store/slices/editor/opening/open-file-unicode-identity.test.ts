import type * as RuntimeRpcCallModule from '@/runtime/rpc/calls/runtime-rpc-call'
import { link, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestStore, seedStore } from '@/store/testing/app-store-test-fixture'
import {
  drawTabsFromMain,
  type TabsDrawnFromMain
} from '../../tabs/tabs-drawn-from-main.test-fixture'
import { makeWorktree } from '../../worktrees/worktree.test-fixture'
import type { OpenFileOptions } from '../types/editor-files-slice'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeRpcClientWithLayoutApply({
    ...(await importOriginal<typeof RuntimeRpcCallModule>()),
    callRuntimeRpc: vi.fn().mockResolvedValue({ ok: true })
  })
)
vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeLayoutClientWithTestFrames(await importOriginal())
)

const worktreeId = 'local-files'
const composedName = 'Caf\u00e9.md'
const decomposedName = 'Cafe\u0301.md'

let root: string
let store: ReturnType<typeof createTestStore>
let drawn: TabsDrawnFromMain | null = null

async function statFile({
  filePath
}: {
  filePath: string
}): ReturnType<Window['api']['fs']['stat']> {
  const entry = await stat(filePath, { bigint: true })
  return {
    size: Number(entry.size),
    isDirectory: false,
    mtime: 0,
    fileIdentity: `${entry.dev}:${entry.ino}`
  }
}

const stats = vi.fn(statFile)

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
  vi.stubGlobal('navigator', { userAgent: 'Macintosh' })
  vi.stubGlobal('window', {
    api: { fs: { stat: stats } },
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout
  })
  drawn = await drawTabsFromMain(store)
})

afterEach(async () => {
  drawn?.close()
  drawn = null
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

async function writeAliasPair(
  onDiskName: string,
  otherName: string
): Promise<[onDisk: string, other: string]> {
  const onDisk = join(root, onDiskName)
  const other = join(root, otherName)
  await writeFile(onDisk, 'original')
  // Byte-exact volumes need a second directory entry to model APFS's insensitive lookup.
  if (!(await stat(other).catch(() => undefined))) {
    await link(onDisk, other)
  }
  return [onDisk, other]
}

function delayNextIdentity() {
  const ready = Promise.withResolvers<void>()
  stats.mockImplementationOnce(async (args) => {
    await ready.promise
    return statFile(args)
  })
  return () => ready.resolve()
}

describe('opening Unicode-equivalent and case-variant local Mac filenames', () => {
  it.each([
    [decomposedName, composedName],
    [composedName, decomposedName],
    // Git (core.ignorecase=true) keeps printing README.md after a case-only rename to Readme.md.
    ['Readme.md', 'README.md'],
    [composedName, 'CAF\u00c9.md'],
    [composedName, 'CAFE\u0301.md'],
    ['Stra\u00dfe.md', 'STRA\u1e9eE.md']
  ])('reuses the existing editor and its draft for %s opened as %s', async (first, second) => {
    const [firstPath, secondPath] = await writeAliasPair(first, second)
    const id = await open(firstPath)
    expect(id).toBe(firstPath)
    store.getState().setEditorDraft(firstPath, 'unsaved')

    expect(await open(secondPath)).toBe(id)
    expect(store.getState().openFiles.map((file) => file.filePath)).toEqual([firstPath])
    expect(store.getState().editorDrafts[firstPath]).toBe('unsaved')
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

  it('keeps two files separate when the volume stores both letter cases', async ({ skip }) => {
    const lower = join(root, 'readme.md')
    const upper = join(root, 'README.md')
    await writeFile(lower, 'first')
    if (await stat(upper).catch(() => undefined)) {
      skip('The volume resolves both names to the same file')
    }
    await writeFile(upper, 'second', { flag: 'wx' })

    expect(await open(lower)).not.toBe(await open(upper))
    expect(store.getState().openFiles.map((file) => file.filePath)).toEqual([lower, upper])
  })

  it('keeps both editor paths if the identity probe fails', async () => {
    const decomposed = join(root, decomposedName)
    const composed = join(root, composedName)
    const saved = await open(decomposed)
    expect(saved).toBe(decomposed)
    store.getState().setEditorDraft(decomposed, 'unsaved')

    expect(await open(composed)).not.toBe(saved)
    expect(store.getState().openFiles.map((file) => file.filePath)).toEqual([decomposed, composed])
    expect(store.getState().editorDrafts[decomposed]).toBe('unsaved')
  })

  it('keeps the newest permanent open selected when the older lookup completes first', async () => {
    const [firstOnDisk, firstAlias] = await writeAliasPair(decomposedName, composedName)
    const [secondOnDisk, secondAlias] = await writeAliasPair(
      'Re\u0301sume\u0301.md',
      'R\u00e9sum\u00e9.md'
    )
    const firstId = await open(firstOnDisk)
    const secondId = await open(secondOnDisk)
    const anchorId = await open(join(root, 'anchor.md'))
    const releaseFirst = delayNextIdentity()
    const openingFirst = open(firstAlias)
    const releaseSecond = delayNextIdentity()
    const openingSecond = open(secondAlias)

    releaseFirst()
    expect(await openingFirst).toBe(firstId)
    expect(store.getState().activeFileId).toBe(anchorId)

    releaseSecond()
    expect(await openingSecond).toBe(secondId)
    expect(store.getState().activeFileId).toBe(secondId)
  })
})
