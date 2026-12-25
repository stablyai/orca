import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { runBundledRipgrepTextSearch } from './bundled-ripgrep-text-search'

let root: string

// Why: rg calls getcwd() at startup, and macOS getcwd() of an unreadable cwd falls back to stat-ing every
// entry of every ancestor. Under a crowded inherited $TMPDIR that took past SEARCH_TIMEOUT_MS, so the
// unreadable-root search resolved as truncated instead of failing; /tmp avoids that crowded ancestor.
const fixtureBase = process.platform === 'darwin' ? realpathSync('/tmp') : tmpdir()

beforeEach(() => {
  root = mkdtempSync(join(fixtureBase, 'orca-search-crlf-'))
  writeFileSync(join(root, 'unix.txt'), 'a = 1;\nb = 2;\n')
  writeFileSync(join(root, 'win.txt'), 'a = 1;\r\nb = 2;\r\n')
})

afterEach(() => rmSync(root, { recursive: true }))

function search(query: string, includePattern?: string) {
  return runBundledRipgrepTextSearch({
    options: { query, rootPath: root, useRegex: true, includePattern },
    rootPath: root,
    resultRootPath: root,
    onSpawn: () => () => undefined
  })
}

async function matchesByFile(query: string, includePattern?: string): Promise<unknown[]> {
  const result = await search(query, includePattern)
  return result.files.map(({ relativePath, matches }) => [
    relativePath,
    matches.map(({ line, column, matchLength }) => [line, column, matchLength])
  ])
}

it('matches $ before CRLF without rejecting \\r or losing \\z on LF files', async () => {
  expect(await matchesByFile('1;$')).toEqual([
    ['unix.txt', [[1, 5, 2]]],
    ['win.txt', [[1, 5, 2]]]
  ])
  expect(await matchesByFile('1;\\r$')).toEqual([['win.txt', [[1, 5, 3]]]])
  expect(await matchesByFile('1;\\U0000000D$')).toEqual([['win.txt', [[1, 5, 3]]]])
  expect(await matchesByFile('1;\\z|none$')).toEqual([['unix.txt', [[1, 5, 2]]]])
  expect(await matchesByFile('(?x)( ?-m)1;$')).toEqual([['unix.txt', [[1, 5, 2]]]])
})

it('matches $ before CRLF when only case folding is disabled inside the regex', async () => {
  writeFileSync(join(root, 'unix.txt'), 'TODO\ntodo\n')
  writeFileSync(join(root, 'win.txt'), 'TODO\r\ntodo\r\n')
  expect(await matchesByFile('(?-i:TODO)$')).toEqual([
    ['unix.txt', [[1, 1, 4]]],
    ['win.txt', [[1, 1, 4]]]
  ])
})

it('matches $ before CRLF after a non-CR escape and still accepts every CR escape', async () => {
  writeFileSync(join(root, 'tail.txt'), 'c \r\n')
  for (const query of ['\\x20$', '\\u{20}$', '\\\\x0d|\\x20$']) {
    expect(await matchesByFile(query, 'tail.txt')).toEqual([['tail.txt', [[1, 2, 1]]]])
  }
  for (const query of ['\\x0D', '\\x{0d}', '\\u000D', '\\U{D}', '(?x)\\x 0 d', '\\cM', '\\o{15}']) {
    expect(await matchesByFile(`1;${query}$`)).toEqual([['win.txt', [[1, 5, 3]]]])
  }
})

it('matches look-around, which needs PCRE2, and still matches $ before CRLF', async () => {
  expect(await matchesByFile('(?<=a = )1(?=;$)')).toEqual([
    ['unix.txt', [[1, 5, 1]]],
    ['win.txt', [[1, 5, 1]]]
  ])
})

it('keeps an include filter for a folder whose name starts with #', async () => {
  mkdirSync(join(root, '#drafts'))
  writeFileSync(join(root, '#drafts', 'note.txt'), 'a = 1;\n')
  expect(await matchesByFile('1;$', '#drafts/**')).toEqual([['#drafts/note.txt', [[1, 5, 2]]]])
})

it('searches every folder named in the include, at any depth, and matches nothing for a bare /', async () => {
  for (const dir of ['src', 'packages/app/src', 'other']) {
    mkdirSync(join(root, dir), { recursive: true })
  }
  writeFileSync(join(root, 'src', 'y.txt'), 'a = 1;\n')
  writeFileSync(join(root, 'packages/app/src', 'n.txt'), 'a = 1;\n')
  writeFileSync(join(root, 'other', 'src'), 'a = 1;\n')
  const files = async (includePattern: string) =>
    (await search('1;$', includePattern)).files.map((file) => file.relativePath).sort()
  expect(await files('src')).toEqual(['other/src', 'packages/app/src/n.txt', 'src/y.txt'])
  expect(await files('src/')).toEqual(['packages/app/src/n.txt', 'src/y.txt'])
  expect(await files('/')).toEqual([])
  expect(await files('foo\\/,*.txt')).toEqual([
    'packages/app/src/n.txt',
    'src/y.txt',
    'unix.txt',
    'win.txt'
  ])
})

it('applies a typed (NFC) include or exclude to a folder name stored decomposed (NFD)', async () => {
  const folder = 'café'
  mkdirSync(join(root, folder))
  writeFileSync(join(root, folder, 'menu.txt'), 'a = 1;\n')
  const files = async (includePattern?: string, excludePattern?: string) =>
    (
      await runBundledRipgrepTextSearch({
        options: { query: '1;$', rootPath: root, useRegex: true, includePattern, excludePattern },
        rootPath: root,
        resultRootPath: root,
        onSpawn: () => () => undefined
      })
    ).files.map((file) => file.relativePath.normalize('NFC'))
  expect(await files('café')).toEqual(['café/menu.txt'])
  expect(await files(undefined, 'café')).toEqual(['unix.txt', 'win.txt'])
})

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'skips unreadable files and folders but still fails for an unreadable root or a bad regex',
  async () => {
    writeFileSync(join(root, 'secret.txt'), 'a = 1;\n')
    mkdirSync(join(root, 'locked'))
    chmodSync(join(root, 'secret.txt'), 0)
    chmodSync(join(root, 'locked'), 0)
    try {
      expect(await search('no-such-text')).toMatchObject({ files: [], truncated: false })
      const hits = await search('b = 2')
      expect(hits.files.map((file) => file.relativePath).sort()).toEqual(['unix.txt', 'win.txt'])
      expect(hits.truncated).toBe(false)
      await expect(search('(')).rejects.toThrow('Search failed (2)')
      chmodSync(root, 0o300)
      await expect(search('b = 2')).rejects.toThrow('Search failed (2)')
    } finally {
      chmodSync(root, 0o700)
      chmodSync(join(root, 'secret.txt'), 0o600)
      chmodSync(join(root, 'locked'), 0o700)
    }
  }
)
