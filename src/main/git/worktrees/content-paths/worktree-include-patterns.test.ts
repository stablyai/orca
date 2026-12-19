import { describe, expect, it } from 'vitest'
import {
  canDescendInto,
  isPathIncluded,
  isSafeIncludePath,
  literalIncludeRule,
  mayNegateInside,
  parseIncludeLine,
  type IncludeRule
} from './worktree-include-patterns'

function rulesOf(...lines: string[]): IncludeRule[] {
  return lines.map((line) => {
    const parsed = parseIncludeLine(line)
    if (parsed?.kind === 'literal') {
      return literalIncludeRule(parsed.path)
    }
    if (parsed?.kind === 'pattern') {
      return parsed.rule
    }
    throw new Error(`not a rule: ${line}`)
  })
}

// A trailing slash marks a directory, as in .gitignore.
function included(rules: IncludeRule[], path: string): boolean {
  return isPathIncluded(rules, path.replace(/\/$/, '').split('/'), path.endsWith('/'))
}

function segmentsOf(path: string): string[] {
  return path.split('/')
}

describe('pattern matching', () => {
  it.each([
    // [lines, path, expected]
    [['*.log'], 'a.log', true],
    [['*.log'], 'x/y/a.log', true],
    [['*.log'], 'a.txt', false],
    [['.env*'], 'pkg/.env.local', true],
    [['/*.log'], 'a.log', true],
    [['/*.log'], 'x/a.log', false],
    [['docs/*.md'], 'docs/a.md', true],
    [['docs/*.md'], 'x/docs/a.md', false],
    [['**/foo*'], 'foo', true],
    [['**/foo*'], 'a/b/foo2', true],
    [['a/**/b*'], 'a/b', true],
    [['a/**/b*'], 'a/x/y/b', true],
    [['a/**/b*'], 'x/a/b', false],
    [['a/**/b*'], 'b', false],
    [['a/**'], 'a/x', true],
    [['a/**'], 'a/x/y', true],
    [['a/**'], 'a', false],
    [['docs/*.md'], 'docs/sub/a.md', false],
    [['?.txt'], 'a.txt', true],
    [['?.txt'], 'ab.txt', false],
    [['a?c'], 'a/c', false],
    [['*a*'], 'dir/b', false]
  ] as const)('%j on %s -> %s', (lines, path, expected) => {
    expect(included(rulesOf(...lines), path)).toBe(expected)
  })

  it.each([
    [['build*/'], 'build-out/', true],
    [['build*/'], 'build-out', false],
    [['build*/'], 'x/build-out/', true],
    [['build*/'], 'build-out/app.js', true]
  ] as const)('directory-only %j on %s -> %s', (lines, path, expected) => {
    expect(included(rulesOf(...lines), path)).toBe(expected)
  })

  it.each([
    [['*.log', '!keep.log'], 'a.log', true],
    [['*.log', '!keep.log'], 'd/keep.log', false],
    [['*.log', '!keep.log', 'keep*.log'], 'keep.log', true],
    [['.cache', '!.cache/vite/'], '.cache/a.txt', true],
    [['.cache', '!.cache/vite/'], '.cache/vite/', false],
    [['.cache', '!.cache/vite/'], '.cache/vite/x.js', false],
    [['!*.log'], 'a.log', false]
  ] as const)('last match wins %j on %s -> %s', (lines, path, expected) => {
    expect(included(rulesOf(...lines), path)).toBe(expected)
  })

  it('finishes fast on pathological wildcards and returns the right answer', () => {
    const rules = rulesOf('*a*a*a*a*a*a*a*b')
    expect(included(rules, 'a'.repeat(30_000))).toBe(false)
    expect(included(rules, `${'a'.repeat(30_000)}b`)).toBe(true)
    const globstars = rulesOf('**/**/**/**/**/x*')
    expect(included(globstars, `${Array.from({ length: 40 }, () => 'd').join('/')}/x`)).toBe(true)
  })
})

describe('descent predicate', () => {
  it.each([
    [['**/generated-src/jooq/**'], 'svc/generated-src', true],
    [['out/**/*.json'], 'out', true],
    [['**/.envrc'], 'node_modules', false],
    [['**/.envrc'], 'a/b', false],
    [['src/*.env'], 'node_modules', false],
    [['src/*.env'], 'other/src', false],
    [['src/*.env'], 'src', true],
    [['!out/x*'], 'out', false]
  ] as const)('%j into %s -> %s', (lines, dir, expected) => {
    expect(canDescendInto(rulesOf(...lines), segmentsOf(dir))).toBe(expected)
  })

  it.each([
    [['!.cache/vite/'], '.cache', true],
    [['!.cache/vite/'], 'other', false],
    [['!*.keep'], 'anywhere/deep', true],
    [['*.keep'], 'anywhere', false]
  ] as const)('negation %j inside %s -> %s', (lines, dir, expected) => {
    expect(mayNegateInside(rulesOf(...lines), segmentsOf(dir))).toBe(expected)
  })
})

describe('line parsing', () => {
  it.each([
    '../x/*',
    'a/../*.env',
    '!../x*',
    'C:/x/*',
    '//x/*',
    '.git/*',
    '/.git/*.cfg',
    '[ab]*.env',
    '!app[1].env',
    'a\\*.env'
  ])('rejects %s', (line) => {
    expect(parseIncludeLine(line)?.kind).toBe('rejected')
  })

  it('keeps lines without wildcards literal, with historical normalization', () => {
    expect(parseIncludeLine('.env')).toEqual({ kind: 'literal', path: '.env' })
    expect(parseIncludeLine('./.cache/')).toEqual({ kind: 'literal', path: '.cache' })
    expect(parseIncludeLine('a\\b')).toEqual({ kind: 'literal', path: 'a/b' })
    expect(parseIncludeLine('[locale]/.env')).toEqual({ kind: 'literal', path: '[locale]/.env' })
    expect(parseIncludeLine('# note')).toBeNull()
    expect(parseIncludeLine('  ')).toBeNull()
  })

  it('treats a bare negation as an any-depth pattern', () => {
    expect(parseIncludeLine('!foo')).toEqual({
      kind: 'pattern',
      rule: { negated: true, dirOnly: false, segments: ['**', 'foo'] }
    })
  })

  it('refuses unsafe literal paths', () => {
    expect(isSafeIncludePath('/etc/passwd')).toBe(false)
    expect(isSafeIncludePath('a/../b')).toBe(false)
    expect(isSafeIncludePath('.git/config')).toBe(false)
    expect(isSafeIncludePath('a/b')).toBe(true)
  })
})
