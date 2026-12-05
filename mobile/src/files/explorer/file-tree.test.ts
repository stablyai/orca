import { describe, expect, it } from 'vitest'
import {
  flattenDirectoryCache,
  nextCompactFolderPaths,
  type DirectoryCache,
  type FileExplorerRow,
  type MobileDirEntry,
  type TreeNode
} from './file-tree'

const folder = (name: string): MobileDirEntry => ({ name, isDirectory: true })
const file = (name: string): MobileDirEntry => ({ name, isDirectory: false })

function directoryRow(row: FileExplorerRow | undefined): TreeNode {
  expect(row?.kind).toBe('directory')
  if (row?.kind !== 'directory') {
    throw new Error('expected a directory row')
  }
  return row
}

describe('mobile file tree compact folders', () => {
  it('shows a single-folder chain as one row and opens it at the chain depth', () => {
    const cache: DirectoryCache = {
      '': { entries: [folder('com')] },
      com: { entries: [folder('example')] },
      'com/example': { entries: [folder('app')] },
      'com/example/app': { entries: [file('Main.java')] }
    }

    const closed = flattenDirectoryCache(cache, new Set(), true)
    expect(closed).toHaveLength(1)
    expect(directoryRow(closed[0])).toMatchObject({
      id: 'dir:com',
      name: 'app',
      relativePath: 'com/example/app',
      depth: 0,
      folderChain: ['com', 'com/example', 'com/example/app']
    })

    const open = flattenDirectoryCache(
      cache,
      new Set(['com', 'com/example', 'com/example/app']),
      true
    )
    expect(open).toHaveLength(2)
    expect(directoryRow(open[0]).folderChain).toEqual(['com', 'com/example', 'com/example/app'])
    expect(open[1]).toMatchObject({
      kind: 'text',
      relativePath: 'com/example/app/Main.java',
      depth: 1
    })
  })

  it('folds each single-folder chain independently', () => {
    const cache: DirectoryCache = {
      '': { entries: [folder('com'), folder('nl'), folder('org'), folder('src')] },
      com: { entries: [folder('example')] },
      'com/example': { entries: [folder('app')] },
      'com/example/app': { entries: [file('Main.kt')] },
      nl: { entries: [folder('bedrijf')] },
      'nl/bedrijf': { entries: [folder('platform'), file('README.md')] },
      org: { entries: [folder('acme')] },
      'org/acme': { entries: [folder('service')] },
      'org/acme/service': { entries: [file('Service.kt')] },
      src: { entries: [folder('main'), file('README.md')] },
      'src/main': { entries: [folder('kotlin')] },
      'src/main/kotlin': { entries: [file('App.kt')] }
    }

    const closed = flattenDirectoryCache(cache, new Set(), true)
    expect(closed.map((row) => row.relativePath)).toEqual([
      'com/example/app',
      'nl/bedrijf',
      'org/acme/service',
      'src'
    ])

    const open = flattenDirectoryCache(
      cache,
      new Set([
        'com',
        'com/example',
        'com/example/app',
        'nl',
        'nl/bedrijf',
        'org',
        'org/acme',
        'org/acme/service',
        'src',
        'src/main',
        'src/main/kotlin'
      ]),
      true
    )
    expect(open.map((row) => row.relativePath)).toEqual([
      'com/example/app',
      'com/example/app/Main.kt',
      'nl/bedrijf',
      'nl/bedrijf/platform',
      'nl/bedrijf/README.md',
      'org/acme/service',
      'org/acme/service/Service.kt',
      'src',
      'src/main/kotlin',
      'src/main/kotlin/App.kt',
      'src/README.md'
    ])
    expect(directoryRow(open[2]).folderChain).toEqual(['nl', 'nl/bedrijf'])
    expect(directoryRow(open[5]).folderChain).toEqual(['org', 'org/acme', 'org/acme/service'])
    expect(directoryRow(open[7]).folderChain).toBeUndefined()
    expect(directoryRow(open[8]).folderChain).toEqual(['src/main', 'src/main/kotlin'])
  })

  it('folds a deep chain in a larger tree without merging siblings', () => {
    const cache: DirectoryCache = {
      '': {
        entries: [folder('deep'), folder('many'), folder('other'), folder('src'), file('README.md')]
      },
      many: {
        entries: Array.from({ length: 20 }, (_, index) => file(`file-${String(index)}.txt`))
      },
      other: { entries: [folder('a'), folder('b'), file('keep.txt')] },
      'other/a': { entries: [folder('b')] },
      'other/a/b': { entries: [folder('c')] },
      'other/a/b/c': { entries: [folder('d')] },
      'other/a/b/c/d': { entries: [file('notes.txt')] },
      'other/b': { entries: [file('b.txt')] },
      src: { entries: [folder('main'), file('README.md')] },
      'src/main': { entries: [folder('lib')] },
      'src/main/lib': { entries: [file('app.ts')] }
    }
    const deepPath = ['deep', ...Array.from({ length: 8 }, (_, index) => `level-${String(index)}`)]
    const deepChain = deepPath.map((_, index) => deepPath.slice(0, index + 1).join('/'))
    let current = 'deep'
    for (const child of deepPath.slice(1)) {
      cache[current] = { entries: [folder(child)] }
      current = `${current}/${child}`
    }
    cache[current] = { entries: [file('main.txt'), file('util.txt')] }

    const rows = flattenDirectoryCache(cache, new Set(Object.keys(cache).filter(Boolean)), true)

    expect(
      directoryRow(rows.find((row) => row.relativePath === deepChain.at(-1))).folderChain
    ).toEqual(deepChain)
    expect(
      rows.filter((row) => row.kind === 'text' && row.relativePath.startsWith('many/'))
    ).toHaveLength(20)
    expect(
      directoryRow(rows.find((row) => row.relativePath === 'other/a/b/c/d')).folderChain
    ).toEqual(['other/a', 'other/a/b', 'other/a/b/c', 'other/a/b/c/d'])
    expect(
      directoryRow(rows.find((row) => row.relativePath === 'src/main/lib')).folderChain
    ).toEqual(['src/main', 'src/main/lib'])
    expect(rows.filter((row) => row.relativePath === 'many')).toHaveLength(1)
    expect(rows.filter((row) => row.relativePath === 'other')).toHaveLength(1)
  })

  it('keeps a folder its own row when it holds more than the next folder', () => {
    const cache: DirectoryCache = {
      '': { entries: [folder('com')] },
      com: { entries: [folder('example'), file('README.md')] }
    }

    const rows = flattenDirectoryCache(cache, new Set(['com']), true)

    expect(rows).toHaveLength(3)
    expect(directoryRow(rows[0])).toMatchObject({ name: 'com', depth: 0 })
    expect(directoryRow(rows[0]).folderChain).toBeUndefined()
    expect(rows[1]).toMatchObject({ relativePath: 'com/example', depth: 1 })
    expect(rows[2]).toMatchObject({ relativePath: 'com/README.md', depth: 1 })
  })

  it('stops at a part-read folder and at a folder no listing has reached yet', () => {
    const partRead: DirectoryCache = {
      '': { entries: [folder('com')] },
      com: { entries: [folder('example')], hasMore: true }
    }
    expect(
      directoryRow(flattenDirectoryCache(partRead, new Set(), true)[0]).folderChain
    ).toBeUndefined()

    const unread: DirectoryCache = {
      '': { entries: [folder('com')] }
    }
    expect(
      directoryRow(flattenDirectoryCache(unread, new Set(), true)[0]).folderChain
    ).toBeUndefined()
  })

  it('keeps a symlinked child its own row so a loop cannot open forever', () => {
    const cache: DirectoryCache = {
      '': { entries: [folder('d')] },
      d: { entries: [{ name: 'a', isDirectory: true, isSymlink: true }] },
      'd/a': { entries: [{ name: 'a', isDirectory: true, isSymlink: true }] }
    }

    const rows = flattenDirectoryCache(cache, new Set(['d']), true)
    expect(rows.map((row) => row.relativePath)).toEqual(['d', 'd/a'])
    expect(rows.every((row) => row.kind !== 'directory' || row.folderChain === undefined)).toBe(
      true
    )
    expect(nextCompactFolderPaths(cache, new Set(['d']))).toEqual([])
  })

  it('shows every folder on its own when compact folders is off', () => {
    const cache: DirectoryCache = {
      '': { entries: [folder('com')] },
      com: { entries: [folder('example')] },
      'com/example': { entries: [folder('app')] },
      'com/example/app': { entries: [file('Main.java')] }
    }

    const rows = flattenDirectoryCache(
      cache,
      new Set(['com', 'com/example', 'com/example/app']),
      false
    )

    expect(rows.map((row) => row.relativePath)).toEqual([
      'com',
      'com/example',
      'com/example/app',
      'com/example/app/Main.java'
    ])
    expect(rows.map((row) => row.depth)).toEqual([0, 1, 2, 3])
    expect(rows.every((row) => row.kind !== 'directory' || row.folderChain === undefined)).toBe(
      true
    )
  })

  it('opens the next folder in a chain as each listing arrives', () => {
    const cache: DirectoryCache = {
      '': { entries: [folder('com')] },
      com: { entries: [folder('example')] },
      'com/example': { entries: [folder('app')] },
      'com/example/app': { entries: [file('Main.java')] }
    }

    expect(nextCompactFolderPaths(cache, new Set(['com']))).toEqual(['com/example'])
    expect(nextCompactFolderPaths(cache, new Set(['com', 'com/example']))).toEqual([
      'com/example/app'
    ])
    expect(
      nextCompactFolderPaths(cache, new Set(['com', 'com/example', 'com/example/app']))
    ).toEqual([])
    // A chain whose parent is closed is not on screen, so nothing opens behind it.
    expect(nextCompactFolderPaths(cache, new Set(['com/example']))).toEqual([])
  })
})
