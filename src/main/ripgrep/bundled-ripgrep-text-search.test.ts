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
import { buildRgArgs } from '#shared/file-search/text-search'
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

it('matches $ before CRLF without rejecting \\r or losing \\z on LF files', async () => {
  expect(await matchesByFile('1;$')).toEqual([
    ['unix.txt', [[1, 5, 2]]],
    ['win.txt', [[1, 5, 2]]]
  ])
  expect(await matchesByFile('1;\\r$')).toEqual([['win.txt', [[1, 5, 3]]]])
  expect(await matchesByFile('^a[^\\r\\n]+$', 'win.txt')).toEqual([['win.txt', [[1, 1, 6]]]])
  expect(await matchesByFile('^a[^\\r\\n\\&&]+$', 'win.txt')).toEqual([['win.txt', [[1, 1, 6]]]])
  expect(await matchesByFile('^a[^\r\n]+$', 'win.txt')).toEqual([['win.txt', [[1, 1, 6]]]])
  expect(await matchesByFile('1;\\U0000000D$')).toEqual([['win.txt', [[1, 5, 3]]]])
  expect(await matchesByFile('1;\\z|none$')).toEqual([['unix.txt', [[1, 5, 2]]]])
  expect(await matchesByFile('(?x)( ?-m)1;$')).toEqual([['unix.txt', [[1, 5, 2]]]])
})

it.each(['(?# [^)1;\\r]?$', '(?x)# [^\n1;\\r]?$'])(
  'keeps an explicit CR after a class opener inside a regex comment: %j',
  async (query) => {
    expect(await matchesByFile(query, 'win.txt')).toEqual([['win.txt', [[1, 5, 3]]]])
  }
)

it.each(['1;[^a--\\r]$', '1;[^a&&\\r]$', '1;[^\\r~~\\r]$'])(
  'keeps CR matches in negated classes with set operations: %j',
  async (query) => {
    expect(await matchesByFile(query, 'win.txt')).toEqual([['win.txt', [[1, 5, 3]]]])
  }
)

it.each(['1;[^[a][^\\r]]$', '1;[^[]a][^\\r]]$'])(
  'keeps CR matches in nested classes without --crlf: %j',
  async (query) => {
    expect(buildRgArgs(query, '.', { useRegex: true })).not.toContain('--crlf')
    expect(await matchesByFile(query, 'win.txt')).toEqual([['win.txt', [[1, 5, 3]]]])
  }
)

it('treats a leading ] and an escaped [ as literal class members', async () => {
  expect(await matchesByFile('^a[^]\\[\\r\\n]+$', 'win.txt')).toEqual([['win.txt', [[1, 1, 6]]]])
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

it('resumes multiline detection after repeated comment openers in a long # comment', () => {
  const query = `(?x)# ${'(?#'.repeat(20_000)}[^[a]\nq\\nq]`
  expect(buildRgArgs(query, '.', { useRegex: true })).toContain('--multiline')
})

it.each(['\n', '\r\n'])('ignores brackets in extended-mode comments before %j', async (eol) => {
  writeFileSync(join(root, 'comment.txt'), `q${eol}q]`)
  expect(await matchesByFile('(?x)# [^[a]\nq\\nq]', 'comment.txt')).toEqual([
    ['comment.txt', [[1, 1, 1]]]
  ])
})

it('treats # literally after leaving an extended-mode group', async () => {
  writeFileSync(join(root, 'scope.txt'), 'q#\r\nq]')
  expect(await matchesByFile('(?x:# [^[a]\nq)#\\nq]', 'scope.txt')).toEqual([
    ['scope.txt', [[1, 1, 2]]]
  ])
})

it.each(['(?x)( ?-x)#1;\\r$', '(?x)(\t?-x:#1;\\x0D)$', '(?x)( # x\n?-x)#1;\\r$'])(
  'treats # literally after a spaced flag change: %j',
  async (query) => {
    writeFileSync(join(root, 'flags.txt'), '#1;\r\n')
    expect(await matchesByFile(query, 'flags.txt')).toEqual([['flags.txt', [[1, 1, 4]]]])
  }
)

it('keeps a space before ? significant outside extended mode', async () => {
  writeFileSync(join(root, 'flags.txt'), 'x#1;\r\n')
  expect(await matchesByFile('( ?x)#1;\\r$', 'flags.txt')).toEqual([['flags.txt', [[1, 1, 5]]]])
})

it('ignores CR in a comment before the flag change', async () => {
  expect(await matchesByFile('(?x)( # \\r\n?-x)1;$', 'win.txt')).toEqual([['win.txt', [[1, 5, 2]]]])
})

it.each(['\n', '\r\n'])('uses PCRE2 class boundaries before %j with a lookahead', async (eol) => {
  writeFileSync(join(root, 'lookahead.txt'), `[${eol}q]`)
  expect(await matchesByFile('(?=\\[)[[a]\\nq]', 'lookahead.txt')).toEqual([
    ['lookahead.txt', [[1, 1, 1]]]
  ])
})

it.each([
  ['\\h[[a]\\nq]', ' [', 2],
  ['\\H[[a]\\nq]', 'x[', 2],
  ['[[\\h]\\nq]', ' ', 1],
  ['^[[\\H]\\nq]', 'x', 1]
] as const)(
  'uses PCRE2 class boundaries for horizontal whitespace escapes: %j',
  async (query, prefix, width) => {
    writeFileSync(join(root, 'space.txt'), `${prefix}\r\nq]`)
    expect(await matchesByFile(query, 'space.txt')).toEqual([['space.txt', [[1, 1, width]]]])
  }
)

it('keeps a nested class intact in the default engine', async () => {
  // Rewriting \n inside the class would add ? as a literal member.
  writeFileSync(join(root, 'nested.txt'), 'a?q\r\nabq\r\n')
  expect(await matchesByFile('a[[b]\\n]q', 'nested.txt')).toEqual([['nested.txt', [[2, 1, 3]]]])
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
  // PCRE2 reads [[] as a literal opening bracket.
  writeFileSync(join(root, 'bracket.txt'), '[\r\nq')
  expect(await matchesByFile('[[]\\nq', 'bracket.txt')).toEqual([['bracket.txt', [[1, 1, 1]]]])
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

  mkdirSync(join(root, '.git'))
  writeFileSync(join(root, '.gitignore'), 'generated.txt\n')
  writeFileSync(join(root, folder, 'generated.txt'), 'a = 1;\n')
  expect(await files('./café')).toEqual(['café/menu.txt'])

  const composed = join(root, 'café')
  if (!existsSync(composed)) {
    mkdirSync(composed)
    writeFileSync(join(composed, 'own.txt'), 'a = 1;\n')
    expect(await files('./café')).toEqual(['café/own.txt'])
    expect(await files(`./${folder}`)).toEqual(['café/menu.txt'])
  }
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
