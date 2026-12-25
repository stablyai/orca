import { describe, expect, it } from 'vitest'
import { readBrowserFolder, readBrowserAttachmentFile } from './browser-attachment-files'
import {
  BROWSER_FOLDER_MAX_DEPTH,
  BROWSER_FOLDER_MAX_ENTRIES,
  holdBrowserDrop
} from './browser-folder-drop'

type Tree = { [name: string]: Tree | File }

function fileEntry(name: string, file: File): FileSystemEntry {
  return {
    name,
    isFile: true,
    isDirectory: false,
    file: (ok: (f: File) => void) => ok(file)
  } as never
}

// Hands entries out two at a time, like the browser's paged readEntries.
function dirEntry(name: string, tree: Tree): FileSystemEntry {
  const children = Object.entries(tree).map(([child, value]) =>
    value instanceof File ? fileEntry(child, value) : dirEntry(child, value)
  )
  return {
    name,
    isFile: false,
    isDirectory: true,
    createReader: () => {
      let next = 0
      return {
        readEntries: (ok: (batch: FileSystemEntry[]) => void) => {
          ok(children.slice(next, next + 2))
          next += 2
        }
      }
    }
  } as never
}

function drop(...entries: FileSystemEntry[]): DataTransfer {
  return {
    items: entries.map((entry) => ({
      kind: 'file',
      getAsFile: () => (entry.isFile ? new File([], entry.name) : null),
      webkitGetAsEntry: () => entry
    }))
  } as never
}

describe('holdBrowserDrop', () => {
  it('walks a dropped folder so every directory precedes its contents', async () => {
    const readme = new File(['hi'], 'README.md')
    const data = new File(['1,2'], 'a.csv')
    const empty = new File([], 'empty.txt')
    const tree = { 'README.md': readme, data: { 'a.csv': data, raw: {} }, 'empty.txt': empty }

    const { paths } = await holdBrowserDrop(drop(dirEntry('project', tree)))
    const folder = readBrowserFolder(paths[0]!)

    expect(folder?.error).toBeUndefined()
    expect(folder?.entries.map((entry) => `${entry.kind}:${entry.relativePath}`)).toEqual([
      'file:README.md',
      'directory:data',
      'file:data/a.csv',
      'directory:data/raw',
      'file:empty.txt'
    ])
    expect(folder?.files.get('data/a.csv')).toBe(data)
  })

  it('keeps plain files as held files next to a folder', async () => {
    const loose = new File(['x'], 'loose.txt')
    const { paths } = await holdBrowserDrop(
      drop(fileEntry('loose.txt', loose), dirEntry('dir', {}))
    )

    expect(readBrowserAttachmentFile(paths[0]!)?.name).toBe('loose.txt')
    expect(readBrowserFolder(paths[1]!)?.entries).toEqual([])
  })

  it('records a folder nested past the depth limit as an error instead of walking on', async () => {
    let tree: Tree = { 'deep.txt': new File([], 'deep.txt') }
    for (let i = 0; i < BROWSER_FOLDER_MAX_DEPTH + 1; i += 1) {
      tree = { [`d${i}`]: tree }
    }
    const { paths } = await holdBrowserDrop(drop(dirEntry('root', tree)))

    expect(readBrowserFolder(paths[0]!)?.error).toMatch(/nested deeper/)
  })

  it('records a folder over the entry limit as an error', async () => {
    const tree: Tree = {}
    for (let i = 0; i <= BROWSER_FOLDER_MAX_ENTRIES; i += 1) {
      tree[`f${i}`] = {}
    }
    const { paths } = await holdBrowserDrop(drop(dirEntry('big', tree)))

    expect(readBrowserFolder(paths[0]!)?.error).toMatch(/more than/)
  })

  it('refuses a name the host would split on its backslash', async () => {
    const { paths } = await holdBrowserDrop(
      drop(dirEntry('dir', { 'a\\b.txt': new File([], 'a\\b.txt') }))
    )

    expect(readBrowserFolder(paths[0]!)?.error).toMatch(/backslash/)
  })

  it('refuses a dropped folder whose own name has a backslash', async () => {
    const { paths } = await holdBrowserDrop(drop(dirEntry('a\\b', {})))

    expect(readBrowserFolder(paths[0]!)?.error).toMatch(/backslash/)
  })

  it('keeps a reason when the browser fails a read without a message', async () => {
    const broken = {
      name: 'broken',
      isFile: false,
      isDirectory: true,
      createReader: () => ({
        readEntries: (_ok: unknown, fail: (error: DOMException) => void) =>
          fail(new DOMException('', 'NotReadableError'))
      })
    } as never as FileSystemEntry

    const { paths } = await holdBrowserDrop(drop(broken))

    expect(readBrowserFolder(paths[0]!)?.error).toBe("Could not read 'broken'")
  })
})
