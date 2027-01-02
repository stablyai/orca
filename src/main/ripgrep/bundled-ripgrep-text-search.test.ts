import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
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

function search(query: string, includePattern?: string, excludePattern?: string) {
  return runBundledRipgrepTextSearch({
    options: { query, rootPath: root, useRegex: true, includePattern, excludePattern },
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

it('finds a whole word that is written with the symbol beside it', async () => {
  writeFileSync(
    join(root, 'cart.ts'),
    'total(items) + subtotal(items)\n<Row>x.y</Row> $total\nx\u203fname(\u203fname(\n'
  )
  const matches = async (query: string) => {
    const options = { query, rootPath: root, wholeWord: true, includePattern: 'cart.ts' }
    const result = await runBundledRipgrepTextSearch({
      options,
      rootPath: root,
      resultRootPath: root,
      onSpawn: () => () => undefined
    })
    return result.files.flatMap((file) => file.matches.map(({ line, column }) => [line, column]))
  }
  expect(await matches('total(')).toEqual([[1, 1]])
  expect(await matches('(items)')).toEqual([
    [1, 6],
    [1, 24]
  ])
  expect(await matches('<Row>')).toEqual([[2, 1]])
  expect(await matches('.y')).toEqual([[2, 7]])
  expect(await matches('.')).toEqual([[2, 7]])
  // \u203f joins words, so only the second one starts a word.
  expect(await matches('\u203fname(')).toEqual([[3, 8]])
  expect(await matches('total')).toEqual([
    [1, 1],
    [2, 17]
  ])
})

it('matches \\A only at the start of LF and CRLF files', async () => {
  // Why: without --multiline rg searches line by line, so \A matched the start of every line.
  expect(await matchesByFile('\\Ab = 2;')).toEqual([])
  // PCRE2 skips a comment, so this one must not make the search run across lines.
  expect(await matchesByFile('(?# \\A)1;\\s+b')).toEqual([])
  expect(await matchesByFile('\\Aa = 1;')).toEqual([
    ['unix.txt', [[1, 1, 6]]],
    ['win.txt', [[1, 1, 6]]]
  ])
})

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

it('matches a negated class before $ on both CRLF and LF lines', async () => {
  writeFileSync(join(root, 'mixed.txt'), 'id=abc\r\nid=def\n')
  expect(await matchesByFile('^id=[^\\r\\n]+$', 'mixed.txt')).toEqual([
    [
      'mixed.txt',
      [
        [1, 1, 6],
        [2, 1, 6]
      ]
    ]
  ])
})

it('distinguishes PCRE2 control escapes from literal backslashes', async () => {
  expect(await matchesByFile('1;[^\\c\\r]$', 'win.txt')).toEqual([['win.txt', [[1, 5, 3]]]])
  expect(await matchesByFile('1;[^\\cMr]$', 'win.txt')).toEqual([])
  writeFileSync(join(root, 'path.txt'), 'C:\\code\\a\r\n')
  expect(await matchesByFile('^C:\\\\code[^\\r\\n]+$', 'path.txt')).toEqual([
    ['path.txt', [[1, 1, 9]]]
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
  writeFileSync(join(root, 'hash.txt'), '#1;\r\n')
  expect(await matchesByFile('(?x)( ?-x)#1;\\r$', 'hash.txt')).toEqual([['hash.txt', [[1, 1, 4]]]])
})

it('matches across line breaks and places each match on its own line', async () => {
  // rg reports adjacent matching lines as one record, with offsets from the first of them.
  writeFileSync(join(root, 'unix.txt'), 'a = 1;\nb = 2;\na = 1;\nb = 2;\n')
  expect(await matchesByFile('1;$\\n[^\\n]')).toEqual([
    [
      'unix.txt',
      [
        [1, 5, 2],
        [3, 5, 2]
      ]
    ],
    ['win.txt', [[1, 5, 2]]]
  ])
  for (const lineBreak of ['\\x0A', '\\x{a}', '\\u000a', '\\cJ', '\\012', '\\N{U+000A}', '\\R']) {
    expect(await matchesByFile(`a = 1;${lineBreak}b`, 'win.txt')).toEqual([
      ['win.txt', [[1, 1, 6]]]
    ])
  }
  expect(await matchesByFile('(?s)a = 1;.+b', 'win.txt')).toEqual([['win.txt', [[1, 1, 6]]]])
  expect(await matchesByFile('a = 1;[\\s\\S]*?b', 'win.txt')).toEqual([['win.txt', [[1, 1, 6]]]])
  writeFileSync(join(root, 'space.txt'), ' \r\nq]')
  expect(await matchesByFile('[[\\h]\\nq]', 'space.txt')).toEqual([['space.txt', [[1, 1, 1]]]])
  // The `]` of [:alpha:] does not end the class, and \\Q...\\E is literal text.
  writeFileSync(join(root, 'text.txt'), 'x?;\n\\n$\n')
  expect(await matchesByFile('[[:alpha:]\\n];', 'text.txt')).toEqual([])
  expect(await matchesByFile('\\Q\\n$\\E', 'text.txt')).toEqual([['text.txt', [[2, 1, 3]]]])
  // A negated class names no line break, and \\\\n is a backslash and an n.
  expect(await matchesByFile('2[^\\n]*$', 'win.txt')).toEqual([['win.txt', [[2, 5, 2]]]])
  expect(await matchesByFile('\\\\n', 'win.txt')).toEqual([])
})

it('keeps an include filter for a folder whose name starts with #', async () => {
  mkdirSync(join(root, '#drafts'))
  writeFileSync(join(root, '#drafts', 'note.txt'), 'a = 1;\n')
  expect(await matchesByFile('1;$', '#drafts/**')).toEqual([['#drafts/note.txt', [[1, 5, 2]]]])
})

it('searches the root folder when the include is ./', async () => {
  // Why: rg reads `./` as a gitignore line that matches no file, so every result disappeared.
  const result = await search('1;$', './')
  expect(result.files.map((file) => file.relativePath)).toEqual(['unix.txt', 'win.txt'])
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

it('searches a route folder named with its brackets, also where they read as a character class', async () => {
  for (const dir of ['app/[slug]', 'app/[post-id]', 'app/[[...all]]', 'app/s']) {
    mkdirSync(join(root, dir), { recursive: true })
    writeFileSync(join(root, dir, 'page.txt'), 'a = 1;\n')
  }
  const files = async (includePattern?: string, excludePattern?: string) =>
    (await search('1;$', includePattern, excludePattern)).files.map((file) => file.relativePath)
  expect(await files('app/[slug]')).toEqual(['app/[slug]/page.txt', 'app/s/page.txt'])
  expect(await files('app/[slug]/page.txt')).toContain('app/[slug]/page.txt')
  // rg rejects the class because its range runs backwards.
  expect(await files('[post-id]')).toEqual(['app/[post-id]/page.txt'])
  expect(await files('app/[[...all]]/**')).toEqual(['app/[[...all]]/page.txt'])
  expect(await files('app', '[slug], app/[post-id]')).toEqual(['app/[[...all]]/page.txt'])
  expect(await files('app/[!a-z]*')).toHaveLength(3)
  // Classes that rg takes stay classes, and what they name cannot break the added pattern.
  expect(await files('app/[^-9]/*.txt')).toEqual(['app/s/page.txt'])
  expect(await files('app/[{s]/*.txt')).toEqual(['app/s/page.txt'])
  expect(await files('app/\\[post-id\\]/[p]age.txt')).toEqual(['app/[post-id]/page.txt'])
})

it('searches one folder without its git-ignored files or a link out of the root', async () => {
  mkdirSync(join(root, '.git'))
  writeFileSync(join(root, '.gitignore'), 'dist/\n')
  mkdirSync(join(root, 'pkgs/[app]/dist'), { recursive: true })
  writeFileSync(join(root, 'pkgs/[app]/own.txt'), 'a = 1;\n')
  writeFileSync(join(root, 'pkgs/[app]/dist/built.txt'), 'a = 1;\n')
  symlinkSync(fixtureBase, join(root, 'link'), 'junction')
  const files = async (includePattern: string) =>
    (await search('1;$', includePattern)).files.map((file) => file.relativePath)
  expect(await files('pkgs/\\[app\\]/**')).toEqual(['pkgs/[app]/own.txt'])
  // rg reads a bare `-` target as stdin.
  mkdirSync(join(root, '-'))
  writeFileSync(join(root, '-', 'dash.txt'), 'a = 1;\n')
  expect(await files('-/**')).toEqual(['-/dash.txt'])
  expect(await files('link/**')).toEqual([])
  // A typed path keeps to .gitignore too, unless only ignored files match.
  expect(await files('./pkgs')).toEqual(['pkgs/[app]/own.txt'])
  writeFileSync(join(root, '.gitignore'), 'dist/\nown.txt\n')
  expect(await files('./pkgs')).toEqual(['pkgs/[app]/dist/built.txt', 'pkgs/[app]/own.txt'])
  writeFileSync(join(root, '.gitignore'), 'dist/\n')
  expect(await files('missing/**')).toEqual([])
  writeFileSync(join(root, '.git', 'config'), 'a = 1;\n')
  expect(await files('.git/**')).toEqual([])
  expect((await search('1;$', 'pkgs/\\[app\\]/**', 'pkgs')).files).toEqual([])
})

it('keeps git-ignored files out of scoped extension lists with trailing exclusions', async () => {
  // Why: a second extension or an exclusion dropped the folder search and brought back git-ignored files.
  mkdirSync(join(root, '.git'))
  writeFileSync(join(root, '.gitignore'), 'generated.ts\n')
  mkdirSync(join(root, 'src', 'types'), { recursive: true })
  for (const file of ['source.tsx', 'generated.ts', 'source.test.ts']) {
    writeFileSync(join(root, 'src', 'types', file), 'needle\n')
  }

  const files = async (includePattern: string) => {
    const result = await runBundledRipgrepTextSearch({
      options: { query: 'needle', rootPath: root, includePattern, includeSkipsIgnored: true },
      rootPath: root,
      resultRootPath: root,
      onSpawn: () => () => undefined
    })
    return result.files.map((file) => file.relativePath)
  }
  const extensions = 'src/types/**/*.ts, src/types/**/*.tsx'
  expect(await files(`${extensions}, !*.test.ts`)).toEqual(['src/types/source.tsx'])
  expect(await files(`${extensions}, !src`)).toEqual([])
  // Why: `*.ts*` (ts and tsx together) fell back to a plain --glob and re-included generated.ts.
  expect(await files('*.ts*, !*.test.ts')).toEqual(['src/types/source.tsx'])
})

it('applies a typed (NFC) include or exclude to a folder name stored decomposed (NFD)', async () => {
  const folder = 'café'
  mkdirSync(join(root, folder))
  writeFileSync(join(root, folder, 'menu.txt'), 'a = 1;\n')
  const files = async (includePattern?: string, excludePattern?: string) =>
    (
      await runBundledRipgrepTextSearch({
        options: {
          query: '1;$',
          rootPath: root,
          useRegex: true,
          includePattern,
          excludePattern,
          includeSkipsIgnored: true
        },
        rootPath: root,
        resultRootPath: root,
        onSpawn: () => () => undefined
      })
    ).files.map((file) => file.relativePath.normalize('NFC'))
  expect(await files('café')).toEqual(['café/menu.txt'])
  expect(await files(undefined, 'café')).toEqual(['unix.txt', 'win.txt'])

  mkdirSync(join(root, '.git'))
  writeFileSync(join(root, '.gitignore'), 'generated.txt\n')
  writeFileSync(join(root, folder, 'generated.txt'), 'a = 1;\n')
  expect(await files('./café')).toEqual(['café/menu.txt'])
  expect(await files('café/**/*.txt')).toEqual(['café/menu.txt'])

  const composed = join(root, 'café')
  if (!existsSync(composed)) {
    mkdirSync(composed)
    writeFileSync(join(composed, 'own.txt'), 'a = 1;\n')
    expect(await files('./café')).toEqual(['café/own.txt'])
    expect(await files(`./${folder}`)).toEqual(['café/menu.txt'])
    expect((await files('café/**/*.txt')).sort()).toEqual(['café/menu.txt', 'café/own.txt'])
  }

  for (const dir of ['[slug]', 's']) {
    mkdirSync(join(root, folder, dir))
    writeFileSync(join(root, folder, dir, 'page.txt'), 'a = 1;\n')
  }
  expect((await files('café/[slug]')).sort()).toEqual(['café/[slug]/page.txt', 'café/s/page.txt'])
  expect(await files(undefined, 'café/[slug]')).not.toContain('café/[slug]/page.txt')
  expect(await files('café/[ś]')).toEqual([])
  writeFileSync(join(root, folder, '[slug]', 'generated.txt'), 'a = 1;\n')
  expect(await files('café/\\[slug\\]/**/*.txt')).toEqual(['café/[slug]/page.txt'])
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
