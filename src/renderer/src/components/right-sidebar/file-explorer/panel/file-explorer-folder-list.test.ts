import { describe, expect, it } from 'vitest'
import { joinPath } from '@/lib/path'
import type { DirEntry } from '../../../../../../shared/file-listing/directory-entry'
import { listFileExplorerFolders, readListedFolderEntries } from './file-explorer-folder-list'

const ROOT = '/repo'

function dir(name: string, isSymlink = false): DirEntry {
  return { name, isDirectory: true, isSymlink }
}

function file(name: string): DirEntry {
  return { name, isDirectory: false, isSymlink: false }
}

describe('readListedFolderEntries', () => {
  it('shares a directory budget across pages and siblings before filtering', async () => {
    const budget = { remaining: 2 }
    const signal = new AbortController().signal
    let calls = 0
    const read = async () => {
      calls++
      return { entries: [dir('a'), dir('b'), dir('c')], hasMore: true }
    }
    expect(await readListedFolderEntries(read, signal, budget)).toHaveLength(2)
    expect(await readListedFolderEntries(read, signal, budget)).toEqual([])
    expect(calls).toBe(1)
  })

  it('stops at the first file because directories are listed first', async () => {
    const calls: (string | undefined)[] = []
    const entries = await readListedFolderEntries(async (after) => {
      calls.push(after?.name)
      if (after === undefined) {
        return {
          entries: [dir('src'), dir('docs'), file('README.md')],
          hasMore: true
        }
      }
      return { entries: [file('notes.txt')], hasMore: false }
    }, new AbortController().signal)

    expect(calls).toEqual([undefined])
    expect(entries.map((entry) => entry.name)).toEqual(['src', 'docs'])
  })

  it('reads the next page when a full page is only directories', async () => {
    const entries = await readListedFolderEntries(async (after) => {
      if (after === undefined) {
        return { entries: [dir('a'), dir('b')], hasMore: true }
      }
      return { entries: [dir('c'), file('d')], hasMore: true }
    }, new AbortController().signal)

    expect(entries.map((entry) => entry.name)).toEqual(['a', 'b', 'c'])
  })
})

describe('listFileExplorerFolders', () => {
  function tree(entries: Record<string, DirEntry[]>) {
    const reads: string[] = []
    return {
      reads,
      readDirectory: async (path: string) => {
        reads.push(path)
        const found = entries[path]
        if (!found) {
          throw new Error(`missing ${path}`)
        }
        return found
      }
    }
  }

  it('includes empty folders and skips files, links, dotfolders, .git, and node_modules', async () => {
    const listing = tree({
      [ROOT]: [
        dir('src'),
        dir('empty'),
        file('README.md'),
        dir('.git'),
        dir('node_modules'),
        dir('link', true),
        dir('.hidden')
      ],
      [joinPath(ROOT, 'src')]: [file('main.ts'), dir('components')],
      [joinPath(ROOT, 'src/components')]: [],
      [joinPath(ROOT, 'empty')]: [],
      [joinPath(ROOT, '.hidden')]: [dir('nested')]
    })

    const result = await listFileExplorerFolders({
      worktreePath: ROOT,
      rootPath: ROOT,
      showDotfiles: false,
      signal: new AbortController().signal,
      readDirectory: listing.readDirectory
    })

    expect(result).toEqual({
      paths: ['src', 'empty', 'src/components'],
      truncated: false
    })
    expect(listing.reads).not.toContain(joinPath(ROOT, '.hidden'))
    expect(listing.reads).not.toContain(joinPath(ROOT, 'node_modules'))
  })

  it('does not descend into a folder the ignore filter drops', async () => {
    const listing = tree({
      [ROOT]: [dir('src'), dir('dist')],
      [joinPath(ROOT, 'src')]: [dir('empty')],
      [joinPath(ROOT, 'src/empty')]: [],
      [joinPath(ROOT, 'dist')]: [dir('client')]
    })

    const result = await listFileExplorerFolders({
      worktreePath: ROOT,
      rootPath: ROOT,
      showDotfiles: true,
      signal: new AbortController().signal,
      readDirectory: listing.readDirectory,
      filterIgnored: async (paths) => paths.filter((path) => path !== 'dist')
    })

    expect(result.paths).toEqual(['src', 'src/empty'])
    expect(listing.reads).not.toContain(joinPath(ROOT, 'dist'))
  })

  it('keeps sibling folders when one child read fails, and throws when the root read fails', async () => {
    const listing = tree({
      [ROOT]: [dir('src'), dir('empty')],
      [joinPath(ROOT, 'empty')]: []
    })

    const result = await listFileExplorerFolders({
      worktreePath: ROOT,
      rootPath: ROOT,
      showDotfiles: true,
      signal: new AbortController().signal,
      readDirectory: listing.readDirectory
    })
    expect(result).toEqual({ paths: ['src', 'empty'], truncated: true })

    await expect(
      listFileExplorerFolders({
        worktreePath: ROOT,
        rootPath: ROOT,
        showDotfiles: true,
        signal: new AbortController().signal,
        readDirectory: async () => {
          throw new Error('offline')
        }
      })
    ).rejects.toThrow('offline')
  })

  it('lists folders under a scoped root and keeps slash-separated paths on a Windows worktree', async () => {
    const windowsRoot = 'C:\\repo'
    const src = joinPath(windowsRoot, 'src')
    const empty = joinPath(windowsRoot, 'src/empty')
    const listing = tree({
      [src]: [dir('empty')],
      [empty]: []
    })

    const result = await listFileExplorerFolders({
      worktreePath: windowsRoot,
      rootPath: src,
      showDotfiles: true,
      signal: new AbortController().signal,
      readDirectory: listing.readDirectory
    })

    expect(result).toEqual({ paths: ['src/empty'], truncated: false })
    expect(listing.reads).toEqual([src, empty])
  })
})
