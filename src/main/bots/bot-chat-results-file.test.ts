import { mkdtemp, open, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import type * as fsPromises from 'node:fs/promises'
import type * as retryOperations from '../../shared/file-write/windows-retry-file-operations'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { publishBotResults, readResultsFile } from './bot-chat-results-file'

const publication = vi.hoisted(() => ({
  beforeLink: vi.fn<(staged: string, destination: string) => Promise<void>>(),
  beforeRename: vi.fn<(staged: string, destination: string) => Promise<void>>()
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof fsPromises>()
  return {
    ...fs,
    link: async (staged: string, destination: string) => {
      await publication.beforeLink(staged, destination)
      await fs.link(staged, destination)
    }
  }
})

vi.mock('../../shared/file-write/windows-retry-file-operations', async (importOriginal) => {
  const fs = await importOriginal<typeof retryOperations>()
  return {
    ...fs,
    renameFileWithWindowsRetryAsync: async (
      ...args: Parameters<typeof fs.renameFileWithWindowsRetryAsync>
    ) => {
      await publication.beforeRename(args[0], args[1])
      return fs.renameFileWithWindowsRetryAsync(...args)
    }
  }
})

afterEach(() => {
  publication.beforeLink.mockReset()
  publication.beforeRename.mockReset()
})

async function withResultPath(run: (destination: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'orca-results-publication-'))
  try {
    await run(join(root, '결과물.md'))
    expect(await readdir(root)).toEqual(['결과물.md'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

it('publishes a complete initial file and preserves a file created at the last moment', async () => {
  await withResultPath(async (path) => {
    const content = '# First file\n\n- [Result](file.md)\n'.repeat(1_024)
    publication.beforeLink.mockImplementationOnce(async (staged, destination) => {
      expect(await readFile(staged, 'utf8')).toBe(content)
      await expect(readFile(destination)).rejects.toMatchObject({ code: 'ENOENT' })
    })
    expect(await publishBotResults(path, content, null)).toBe(true)
    expect(await readFile(path, 'utf8')).toBe(content)

    await rm(path)
    publication.beforeLink.mockImplementationOnce(async (_, destination) => {
      await writeFile(destination, '# User-provided results\n', { flag: 'wx' })
    })
    expect(await publishBotResults(path, content, null)).toBe(false)
    expect(await readFile(path, 'utf8')).toBe('# User-provided results\n')
  })
})

it('leaves full data after interruption, refuses concurrent edits and atomically replaces on retry', async () => {
  await withResultPath(async (path) => {
    const original = '# User title\n\nPreamble.\n'
    const replacement = original + '- [New](new.md)\n'.repeat(512)
    await writeFile(path, original, { mode: 0o640 })
    const expected = await readResultsFile(path)
    const mode = (await stat(path)).mode
    publication.beforeRename.mockImplementationOnce(async (staged, destination) => {
      expect(await readFile(staged, 'utf8')).toBe(replacement)
      expect(await readFile(destination, 'utf8')).toBe(original)
      throw new Error('interrupted before replacement')
    })
    await expect(publishBotResults(path, replacement, expected)).rejects.toThrow('interrupted')
    expect(await readFile(path, 'utf8')).toBe(original)

    const edit = `${original}A concurrent edit.\n`
    publication.beforeRename.mockImplementationOnce(async (_, destination) => {
      await writeFile(destination, edit)
    })
    expect(await publishBotResults(path, replacement, expected)).toBe(false)
    expect(await readFile(path, 'utf8')).toBe(edit)

    const reader = await open(path)
    try {
      const revised = `${edit}- [New](new.md)\n`
      expect(await publishBotResults(path, revised, await readResultsFile(path))).toBe(true)
      expect(await reader.readFile('utf8')).toBe(edit)
      expect(await readFile(path, 'utf8')).toBe(revised)
      expect((await stat(path)).mode).toBe(mode)
    } finally {
      await reader.close()
    }
  })
})
