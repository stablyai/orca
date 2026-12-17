import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { writeLocalTextFileWithDiskPrecondition } from '../../../filesystem/local-file-io/local-disk-write-precondition'
import {
  readMarkdownTabFromDisk,
  saveMarkdownTabToDisk,
  type ListedMarkdownTab,
  type MarkdownFileIo,
  type MarkdownTabDiskHost
} from './markdown-tab-disk-documents'

let dir: string | undefined

afterEach(async () => {
  if (dir) {
    await rm(dir, { recursive: true, force: true })
    dir = undefined
  }
})

async function saveEditedFile(
  original: Buffer
): Promise<{ outcome: Promise<unknown>; filePath: string }> {
  dir = await mkdtemp(join(tmpdir(), 'orca-markdown-tab-'))
  const filePath = join(dir, 'notes.md')
  await writeFile(filePath, original)
  const io: MarkdownFileIo = {
    readFile: async (_worktreeId, address) => {
      const bytes = await readFile(address.filePath)
      return { content: bytes.toString('utf8'), byteLength: bytes.length, complete: true }
    },
    writeFileIfUnchanged: (_worktreeId, address, content, precondition) =>
      writeLocalTextFileWithDiskPrecondition(address.filePath, content, precondition)
  }
  const file = { filePath, relativePath: 'notes.md', language: 'markdown', worktreeId: 'wt' }
  const host: MarkdownTabDiskHost = {
    getWorkspaceSessionForWorktree: () => ({
      activeRepoId: null,
      activeWorktreeId: null,
      activeTabId: null,
      tabsByWorktree: {},
      terminalLayoutsByTabId: {},
      openFilesByWorktree: { wt: [file] }
    }),
    readFile: io.readFile,
    forSave: async () => io
  }
  const tab: ListedMarkdownTab = {
    id: 'tab',
    mode: 'edit',
    filePath,
    sourceFilePath: filePath,
    sourceRelativePath: 'notes.md',
    isDirty: false
  }
  const read = await readMarkdownTabFromDisk(host, 'wt', tab)
  const edited = read.content.replace('lait.', 'lait!')
  return { outcome: saveMarkdownTabToDisk(host, 'wt', tab, read.version, edited), filePath }
}

describe('saveMarkdownTabToDisk', () => {
  it('refuses a Windows-1252 file instead of rewriting its bytes as U+FFFD', async () => {
    const original = Buffer.from('# Notes\n\nCaf\xe9 au lait.\n\nSmart \x92quotes\x92.\n', 'latin1')
    const { outcome, filePath } = await saveEditedFile(original)

    await expect(outcome).rejects.toThrow('not_utf8')
    expect(await readFile(filePath)).toEqual(original)
  })

  it('does not mark a complete legacy file truncated when raw bytes exceed decoded UTF-8 bytes', async () => {
    const file = {
      filePath: '/r/notes.md',
      relativePath: 'notes.md',
      language: 'markdown',
      worktreeId: 'wt'
    }
    const io: MarkdownFileIo = {
      readFile: async () => ({
        content: '??',
        byteLength: 4,
        complete: true,
        decodedLegacy: true
      }),
      writeFileIfUnchanged: async () => ({ ok: true })
    }
    const host: MarkdownTabDiskHost = {
      getWorkspaceSessionForWorktree: () => ({
        activeRepoId: null,
        activeWorktreeId: null,
        activeTabId: null,
        tabsByWorktree: {},
        terminalLayoutsByTabId: {},
        openFilesByWorktree: { wt: [file] }
      }),
      readFile: io.readFile,
      forSave: async () => io
    }
    const tab: ListedMarkdownTab = {
      id: 'tab',
      mode: 'edit',
      filePath: file.filePath,
      sourceFilePath: file.filePath,
      sourceRelativePath: 'notes.md',
      isDirty: false
    }

    const read = await readMarkdownTabFromDisk(host, 'wt', tab)
    expect(read.truncated).toBeUndefined()
    expect(read.editable).toBe(false)
    expect(read.readOnlyReason).toBe('not_utf8')
  })

  it('keeps an incomplete read read-only at open and at save', async () => {
    const file = {
      filePath: '/r/notes.md',
      relativePath: 'notes.md',
      language: 'markdown',
      worktreeId: 'wt'
    }
    const io: MarkdownFileIo = {
      // Small raw size, but only a prefix of the document was read.
      readFile: async () => ({ content: 'prefix', byteLength: 180_003, complete: false }),
      writeFileIfUnchanged: async () => ({ ok: true })
    }
    const host: MarkdownTabDiskHost = {
      getWorkspaceSessionForWorktree: () => ({
        activeRepoId: null,
        activeWorktreeId: null,
        activeTabId: null,
        tabsByWorktree: {},
        terminalLayoutsByTabId: {},
        openFilesByWorktree: { wt: [file] }
      }),
      readFile: io.readFile,
      forSave: async () => io
    }
    const tab: ListedMarkdownTab = {
      id: 'tab',
      mode: 'edit',
      filePath: file.filePath,
      sourceFilePath: file.filePath,
      sourceRelativePath: 'notes.md',
      isDirty: false
    }

    const read = await readMarkdownTabFromDisk(host, 'wt', tab)
    expect(read.editable).toBe(false)
    expect(read.readOnlyReason).toBe('file_too_large')
    await expect(saveMarkdownTabToDisk(host, 'wt', tab, read.version, 'prefix!')).rejects.toThrow(
      'file_too_large'
    )
  })

  it('saves valid UTF-8 that holds a literal U+FFFD', async () => {
    const { outcome, filePath } = await saveEditedFile(Buffer.from('Caf� au lait.\n'))

    await expect(outcome).resolves.toMatchObject({ isDirty: false })
    expect(await readFile(filePath)).toEqual(Buffer.from('Caf� au lait!\n'))
  })
})
