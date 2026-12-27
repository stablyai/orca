import { mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { rowsAtSelectorRealPath, selectorPathsEqual } from './selector-path-alias'

// realpath the temp root so the registered spellings below are physical on macOS too (#59790).
let directory: string
let checkout: string
let alias: string

beforeEach(async () => {
  directory = await realpath(await mkdtemp(join(tmpdir(), 'orca-selector-alias-')))
  checkout = join(directory, 'checkout')
  await mkdir(checkout)
  alias = join(directory, 'alias')
  await symlink(checkout, alias)
})

afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

describe('the path selector comparison key', () => {
  it('treats /tmp and /private/tmp as one path on macOS', () => {
    expect(selectorPathsEqual('/tmp/orca/repo', '/private/tmp/orca/repo', 'darwin')).toBe(true)
    expect(selectorPathsEqual('/private/tmp/orca/repo/', '/tmp/orca/repo', 'darwin')).toBe(true)
  })

  it('keeps /tmp and /private/tmp distinct off macOS', () => {
    expect(selectorPathsEqual('/tmp/orca/repo', '/private/tmp/orca/repo', 'linux')).toBe(false)
    expect(selectorPathsEqual('/tmp/orca/repo', '/private/tmp/orca/repo', 'win32')).toBe(false)
  })
})

describe('the symlink alias fallback of a path selector', () => {
  it('answers an alias selector for a checkout registered by its physical spelling', async () => {
    const rows = [{ path: checkout }]
    await expect(
      rowsAtSelectorRealPath(
        rows,
        alias,
        (row) => row.path,
        () => true
      )
    ).resolves.toEqual(rows)
  })

  it('answers a physical selector for a checkout registered by an alias spelling', async () => {
    const rows = [{ path: alias }]
    await expect(
      rowsAtSelectorRealPath(
        rows,
        checkout,
        (row) => row.path,
        () => true
      )
    ).resolves.toEqual(rows)
  })

  it('returns each local row sharing the real path, leaving the ambiguity with the caller', async () => {
    const rows = [{ path: checkout }, { path: alias }]
    await expect(
      rowsAtSelectorRealPath(
        rows,
        alias,
        (row) => row.path,
        () => true
      )
    ).resolves.toEqual(rows)
  })

  it('never resolves a row on another host, so its path compares as written', async () => {
    const rows = [{ path: checkout }]
    await expect(
      rowsAtSelectorRealPath(
        rows,
        alias,
        (row) => row.path,
        () => false
      )
    ).resolves.toEqual([])
  })

  it('never resolves a relative selector against the process cwd', async () => {
    const rows = [{ path: await realpath(process.cwd()) }]
    await expect(
      rowsAtSelectorRealPath(
        rows,
        '.',
        (row) => row.path,
        () => true
      )
    ).resolves.toEqual([])
  })

  it('skips a row inside another WSL distro instead of touching it', async () => {
    const rows = [{ path: '//wsl.localhost/Ubuntu/home/dev/repo' }]
    await expect(
      rowsAtSelectorRealPath(
        rows,
        '//wsl.localhost/Debian/home/dev/repo',
        (row) => row.path,
        () => true
      )
    ).resolves.toEqual([])
  })

  it('keeps comparing a missing row path by its lexical spelling', async () => {
    const rows = [{ path: join(directory, 'moved-away') }]
    await expect(
      rowsAtSelectorRealPath(
        rows,
        checkout,
        (row) => row.path,
        () => true
      )
    ).resolves.toEqual([])
  })

  it('returns nothing for an empty catalog', async () => {
    const rows: { path: string }[] = []
    await expect(
      rowsAtSelectorRealPath(
        rows,
        alias,
        (row) => row.path,
        () => true
      )
    ).resolves.toEqual([])
  })
})
