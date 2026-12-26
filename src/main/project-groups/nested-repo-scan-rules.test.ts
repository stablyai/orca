import { describe, expect, it } from 'vitest'
import {
  isIgnoredNestedRepoDirectory,
  readNestedRepoGitignoreRules
} from './nested-repo-scan-rules'

async function isIgnoredByGitignore(gitignore: string, path: string): Promise<boolean> {
  const rules = await readNestedRepoGitignoreRules({
    folderPath: '/root',
    entries: [{ name: '.gitignore', isDirectory: false }],
    filesystem: {
      readDirectory: async () => [],
      readTextFile: async () => `${gitignore}\n`,
      joinPath: (parentPath, childName) => `${parentPath}/${childName}`,
      basename: (filePath) => filePath.split('/').at(-1) ?? filePath,
      hasGitMarker: () => false,
      isSelectedPathGitRepo: () => false
    },
    baseSegments: []
  })
  const segments = path.split('/')
  return isIgnoredNestedRepoDirectory(segments.at(-1) ?? path, segments, rules)
}

// Expected values come from `git check-ignore` with the same .gitignore line.
describe('nested repo gitignore bracket expressions', () => {
  it.each([
    ['cache/[ab]/', 'cache/a', true],
    ['cache/[ab]/', 'cache/c', false],
    ['[!a-c]x', 'dx', true],
    ['[\\]]', ']', true],
    ['[[:digit:]]x', '7x', true],
    ['\\[ab]', '[ab]', true],
    ['foo[', 'foo[', false],
    ['[0-\\9]', '5', true],
    ['foo[/bar', 'foo[/bar', false],
    ['[[:constructor:]]', 'a', false],
    ['[[:valueOf:]]', 'a', false],
    ['[Bb]in/', 'Bin', true],
    ['[!a]/', 'b', true],
    ['[a-c]/', 'c', true],
    ['[]a]/', ']', true],
    // git matches UTF-8 bytes, so a class or ? covers one byte of a multi-byte char.
    ['[é]/', 'é', false],
    ['caf[éè]/', 'café', false],
    ['caf[éè]?', 'café', true],
    ['[a-é]', 'b', true],
    ['[a-é]', 'é', false],
    ['[!a]', 'é', false],
    ['?', 'é', false],
    ['??', 'é', true],
    ['café', 'café', true]
  ])('%s ignores %s: %s', async (gitignore, path, ignored) => {
    expect(await isIgnoredByGitignore(gitignore, path)).toBe(ignored)
  })
})

describe('nested repo gitignore ** and name-only rules', () => {
  it.each([
    // A trailing /** matches what is inside the folder, never the folder itself.
    ['workspaces/**\n!workspaces/alpha', 'workspaces', false],
    ['workspaces/**\n!workspaces/alpha', 'workspaces/alpha', false],
    ['workspaces/**\n!workspaces/alpha', 'workspaces/beta', true],
    ['**/a/**', 'x/a', false],
    ['**/a/**', 'x/a/b', true],
    ['a/**/b', 'a/b', true],
    // A rule without a slash tests the folder's own name; ignored parents are never walked.
    ['*\n!apps', 'apps', false],
    ['*\n!apps', 'apps/foo', true],
    ['*\n!apps\n!apps/**', 'apps/foo', false],
    ['cache\n!/cache', 'cache/sub', false]
  ])('%j ignores %s: %s', async (gitignore, path, ignored) => {
    expect(await isIgnoredByGitignore(gitignore, path)).toBe(ignored)
  })
})

describe('nested repo gitignore whitespace', () => {
  it.each([
    // Leading whitespace is literal, so ` foo/` ignores ` foo` and leaves `foo` visible.
    [' foo/', ' foo', true],
    [' foo/', 'foo', false],
    // Only unescaped trailing spaces drop; `\ ` quotes the space and a trailing tab stays literal.
    ['foo\\ ', 'foo ', true],
    ['foo\t', 'foo', false],
    // An indented `#` or `!` is a literal character, not a comment or negation.
    ['  #note', '  #note', true],
    [' !bang', ' !bang', true],
    // Git skips a leading UTF-8 BOM.
    ['\uFEFFfoo/', 'foo', true],
    // Git drops the CR of a CRLF line, and a final CR with no LF.
    ['foo \r\nbar', 'foo', true],
    ['foo\r', 'foo', true]
  ])('%j ignores %j: %s', async (gitignore, path, ignored) => {
    expect(await isIgnoredByGitignore(gitignore, path)).toBe(ignored)
  })
})
